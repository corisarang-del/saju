import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ balance: null as number | null, failing: false }));
vi.mock("@/utils/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => db.failing
          ? { data: null, error: { message: "down" } }
          : { data: db.balance === null ? null : { balance: db.balance }, error: null },
        upsert: async (row: { balance: number }, options: { ignoreDuplicates: boolean }) => {
          if (db.balance === null || !options.ignoreDuplicates) db.balance = row.balance;
          return { error: null };
        },
      };
      return query;
    },
  }),
}));

import { getStarBalance } from "./star-balance";

describe("star_balance", () => {
  beforeEach(() => { db.balance = null; db.failing = false; });

  it("stores_the_signup_bonus_for_a_new_member", async () => {
    expect(await getStarBalance("user")).toBe(3);
    expect(db.balance).toBe(3);
  });

  it("does_not_refill_a_member_who_used_every_star", async () => {
    db.balance = 0;
    expect(await getStarBalance("user")).toBe(0);
  });

  it("does_not_grant_stars_when_the_balance_cannot_be_read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.failing = true;
    expect(await getStarBalance("user")).toBe(0);
    expect(db.balance).toBeNull();
  });
});
