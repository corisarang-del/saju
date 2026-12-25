import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ calls: [] as unknown[], result: {} as Record<string, unknown> }));
vi.mock("@/utils/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, args: unknown) => {
      db.calls.push([name, args]);
      return { data: [db.result], error: null };
    },
  }),
}));
vi.mock("@/lib/paddle/webhook", () => ({ verifyWebhookSignature: async () => true }));

import { POST } from "@/app/api/webhooks/paddle/route";
import { resolvePaddleStarAdjustment } from "./star-adjustment";

const event = (data: object) => ({
  event_type: "adjustment.updated" as const,
  data: { id: "adj_1", transaction_id: "txn_1", action: "refund", status: "approved", type: "full" as const, ...data },
});
const send = (data: object) =>
  POST(new Request("http://localhost", { method: "POST", body: JSON.stringify(event(data)) }));

describe("paddle_star_adjustment", () => {
  beforeEach(() => {
    db.calls.length = 0;
    db.result = { result: "applied", amount: -10, shortfall: 0 };
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it.each([
    [{}, "reclaim"],
    [{ status: "pending_approval" }, "ignore"],
    [{ status: "rejected" }, "ignore"],
    [{ action: "credit" }, "ignore"],
    [{ action: "chargeback_warning" }, "ignore"],
    [{ type: "partial" }, "review"],
    [{ type: undefined, items: [{ type: "full" }] }, "reclaim"],
    [{ action: "chargeback" }, "reclaim"],
    [{ action: "chargeback", status: "reversed" }, "restore"],
    [{ action: "chargeback_reverse" }, "restore"],
  ])("resolves %o to %s", (data, action) => {
    expect(resolvePaddleStarAdjustment(event(data)).action).toBe(action);
  });

  it("reclaims_stars_for_an_approved_full_refund", async () => {
    expect((await send({})).status).toBe(200);
    expect(db.calls).toEqual([["apply_paddle_star_adjustment", {
      p_adjustment_id: "adj_1", p_transaction_id: "txn_1", p_restore: false,
    }]]);
  });

  it("asks_paddle_to_retry_when_the_refund_arrives_before_the_purchase", async () => {
    db.result = { result: "purchase_not_found", amount: 0, shortfall: 0 };
    expect((await send({})).status).toBe(503);
  });

  it("leaves_partial_refunds_to_a_person", async () => {
    expect((await send({ type: "partial" })).status).toBe(200);
    expect(db.calls).toEqual([]);
  });
});
