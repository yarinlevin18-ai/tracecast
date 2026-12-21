import { NextResponse } from "next/server";
import { getAdminClient, SharingNotConfigured } from "@/lib/supabase/admin";
import { deleteExpiredShares, isAuthorizedCron, type CleanupClient } from "@/lib/share/cleanup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Vercel Cron calls this with "Authorization: Bearer $CRON_SECRET". */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let client: CleanupClient;
  try {
    // SupabaseClient's generic builder types do not line up with the narrow CleanupClient slice.
    client = getAdminClient() as unknown as CleanupClient;
  } catch (err) {
    if (err instanceof SharingNotConfigured) return NextResponse.json({ error: err.message }, { status: 503 });
    throw err;
  }

  try {
    const { deleted } = await deleteExpiredShares(client);
    return NextResponse.json({ deleted });
  } catch (err) {
    console.error("expired share cleanup failed", err);
    return NextResponse.json({ error: "cleanup failed" }, { status: 500 });
  }
}
