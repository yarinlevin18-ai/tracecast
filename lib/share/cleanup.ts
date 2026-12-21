import { createHash, timingSafeEqual } from "node:crypto";
import { BUCKET, TABLE } from "./store";

/** The slice of the Supabase client the cleanup uses, so tests can fake it. */
export type CleanupClient = {
  storage: {
    from: (bucket: string) => {
      remove: (paths: string[]) => Promise<{ error: { message: string } | null }>;
    };
  };
  from: (table: string) => {
    select: (cols: string) => {
      lt: (col: string, value: string) => {
        limit: (n: number) => Promise<{ data: { id: string; storage_path: string }[] | null; error: { message: string } | null }>;
      };
    };
    delete: () => {
      in: (col: string, values: string[]) => Promise<{ error: { message: string } | null }>;
    };
  };
};

export const CLEANUP_BATCH = 100;
export const CLEANUP_MAX_BATCHES = 10;

/**
 * Deletes shares whose expires_at has passed: storage objects first, then
 * their rows, so a failed storage call leaves the rows for the next run.
 * Shares with no expiry (expires_at null) are never touched.
 */
export async function deleteExpiredShares(client: CleanupClient, now: Date = new Date()): Promise<{ deleted: number }> {
  const cutoff = now.toISOString();
  let deleted = 0;
  for (let i = 0; i < CLEANUP_MAX_BATCHES; i++) {
    const { data, error } = await client.from(TABLE).select("id, storage_path").lt("expires_at", cutoff).limit(CLEANUP_BATCH);
    if (error) throw new Error(`expired lookup failed: ${error.message}`);
    if (!data || data.length === 0) break;

    const rm = await client.storage.from(BUCKET).remove(data.map((r) => r.storage_path));
    if (rm.error) throw new Error(`storage remove failed: ${rm.error.message}`);

    const del = await client.from(TABLE).delete().in("id", data.map((r) => r.id));
    if (del.error) throw new Error(`row delete failed: ${del.error.message}`);

    deleted += data.length;
    if (data.length < CLEANUP_BATCH) break;
  }
  return { deleted };
}

/** Constant-time check of an Authorization header against "Bearer <secret>". */
export function isAuthorizedCron(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}
