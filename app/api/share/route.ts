import { NextResponse } from "next/server";
import { getAdminClient, SharingNotConfigured } from "@/lib/supabase/admin";
import { uploadTrace, type StoreClient } from "@/lib/share/store";
import { checkAndRecordShare, hashIp, type LimitClient } from "@/lib/share/ratelimit";
import { MAX_TRACE_BYTES, ValidationError, validateTrace } from "@/lib/share/validate";
import { redactTrace } from "@/lib/share/redact";

export const runtime = "nodejs";
export const maxDuration = 30;

const EXPIRY_CHOICES = new Set([7, 30]);

/**
 * The client address for the rate limiter. Vercel sets x-vercel-forwarded-for
 * and x-real-ip from the connection, so those are preferred; x-forwarded-for
 * is a fallback for other hosts, and only its first value is used.
 */
function clientIp(req: Request): string {
  const first = (h: string) => req.headers.get(h)?.split(",")[0]?.trim() || "";
  return first("x-vercel-forwarded-for") || first("x-real-ip") || first("x-forwarded-for") || "unknown";
}

export async function POST(req: Request) {
  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_TRACE_BYTES) {
    return NextResponse.json({ error: "trace is too large to share" }, { status: 413 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const { trace: rawTrace, expiresInDays = null } = (body ?? {}) as { trace?: unknown; expiresInDays?: unknown };
  if (expiresInDays !== null && !(typeof expiresInDays === "number" && EXPIRY_CHOICES.has(expiresInDays))) {
    return NextResponse.json({ error: "expiresInDays must be 7, 30 or null" }, { status: 400 });
  }

  // The content-length check above catches most oversized bodies; validateTrace is the backstop.
  let trace;
  try {
    trace = validateTrace(rawTrace);
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
  // The share dialog redacts in the browser, but a direct POST skips it, so
  // the server applies the same patterns before anything is stored.
  trace = redactTrace(trace).trace;

  let client: StoreClient;
  try {
    // SupabaseClient's generic builder types do not line up with the narrow StoreClient slice.
    client = getAdminClient() as unknown as StoreClient;
  } catch (err) {
    if (err instanceof SharingNotConfigured) return NextResponse.json({ error: err.message }, { status: 503 });
    throw err;
  }

  const limit = await checkAndRecordShare(client as unknown as LimitClient, hashIp(clientIp(req), process.env.SHARE_IP_SALT || "tracecast"));
  if (!limit.allowed) {
    if (limit.reason === "unavailable") {
      return NextResponse.json({ error: "Sharing is briefly unavailable. Try again in a minute." }, { status: 503 });
    }
    return NextResponse.json({ error: "Too many shares from this network. Try again in an hour." }, { status: 429 });
  }

  try {
    const { id, expiresAt } = await uploadTrace(client, trace, { expiresInDays });
    const url = new URL(`/r/${id}`, req.url).toString();
    return NextResponse.json({ id, url, expiresAt }, { status: 201 });
  } catch (err) {
    console.error("share upload failed", err);
    return NextResponse.json({ error: "upload failed, try again" }, { status: 502 });
  }
}
