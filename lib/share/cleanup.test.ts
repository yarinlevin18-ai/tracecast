import { describe, expect, it, vi } from "vitest";
import { CLEANUP_BATCH, deleteExpiredShares, isAuthorizedCron, type CleanupClient } from "./cleanup";

function fake(batches: { id: string; storage_path: string }[][], fail: { remove?: boolean } = {}) {
  let call = 0;
  const limit = vi.fn(async (n: number) => {
    void n;
    return { data: batches[call++] ?? [], error: null };
  });
  const lt = vi.fn((col: string, value: string) => {
    void col;
    void value;
    return { limit };
  });
  const select = vi.fn((cols: string) => {
    void cols;
    return { lt };
  });
  const inFn = vi.fn(async (col: string, values: string[]) => {
    void col;
    void values;
    return { error: null };
  });
  const remove = vi.fn(async (paths: string[]) => {
    void paths;
    return { error: fail.remove ? { message: "down" } : null };
  });
  const client: CleanupClient = {
    storage: { from: () => ({ remove }) },
    from: () => ({ select, delete: () => ({ in: inFn }) }),
  };
  return { client, lt, remove, inFn };
}

describe("deleteExpiredShares", () => {
  const now = new Date("2026-12-21T03:00:00.000Z");

  it("removes the files and rows of expired shares", async () => {
    const f = fake([[{ id: "a", storage_path: "a.json" }, { id: "b", storage_path: "b.json" }]]);
    expect(await deleteExpiredShares(f.client, now)).toEqual({ deleted: 2 });
    expect(f.lt).toHaveBeenCalledWith("expires_at", "2026-12-21T03:00:00.000Z");
    expect(f.remove).toHaveBeenCalledWith(["a.json", "b.json"]);
    expect(f.inFn).toHaveBeenCalledWith("id", ["a", "b"]);
  });

  it("does nothing when nothing has expired", async () => {
    const f = fake([[]]);
    expect(await deleteExpiredShares(f.client, now)).toEqual({ deleted: 0 });
    expect(f.remove).not.toHaveBeenCalled();
  });

  it("keeps going while batches come back full", async () => {
    const full = Array.from({ length: CLEANUP_BATCH }, (_, i) => ({ id: `x${i}`, storage_path: `x${i}.json` }));
    const f = fake([full, [{ id: "y", storage_path: "y.json" }]]);
    expect(await deleteExpiredShares(f.client, now)).toEqual({ deleted: CLEANUP_BATCH + 1 });
  });

  it("leaves the rows when storage removal fails", async () => {
    const f = fake([[{ id: "a", storage_path: "a.json" }]], { remove: true });
    await expect(deleteExpiredShares(f.client, now)).rejects.toThrow(/storage remove failed/);
    expect(f.inFn).not.toHaveBeenCalled();
  });
});

describe("isAuthorizedCron", () => {
  it("accepts only the exact bearer secret", () => {
    expect(isAuthorizedCron("Bearer s3cret", "s3cret")).toBe(true);
    expect(isAuthorizedCron("Bearer wrong", "s3cret")).toBe(false);
    expect(isAuthorizedCron(null, "s3cret")).toBe(false);
  });

  it("refuses everything when no secret is configured", () => {
    expect(isAuthorizedCron("Bearer ", undefined)).toBe(false);
    expect(isAuthorizedCron("Bearer ", "")).toBe(false);
  });
});
