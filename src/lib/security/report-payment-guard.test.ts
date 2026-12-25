import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reading: {} as Record<string, unknown>,
  userWrites: [] as unknown[],
  adminWrites: [] as Record<string, unknown>[],
  rpc: vi.fn(),
  generateFullAnalysis: vi.fn(),
  generatePreview: vi.fn(),
}));

function query(writes: unknown[], result: () => unknown) {
  const builder: Record<string, unknown> = {};
  for (const name of ["select", "eq", "in"]) builder[name] = () => builder;
  builder.update = (values: unknown) => {
    writes.push(values);
    return builder;
  };
  builder.single = builder.maybeSingle = async () => ({ data: result(), error: null });
  return builder;
}

vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    from: () => query(mocks.userWrites, () => mocks.reading),
  }),
}));
vi.mock("@/utils/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => query(mocks.adminWrites as unknown[], () => ({ id: "reading-1" })),
    rpc: mocks.rpc,
  }),
}));
vi.mock("@/lib/saju/ai/analyzer", () => ({
  generateFullAnalysis: mocks.generateFullAnalysis,
  generatePreview: mocks.generatePreview,
}));
vi.mock("@/lib/saju/advanced-analysis", () => ({ generateAdvancedSajuContext: async () => "" }));

import { POST as analyze } from "@/app/api/saju/analyze/route";
import { POST as preview } from "@/app/api/saju/preview/route";

const request = () =>
  new NextRequest("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ readingId: "reading-1" }),
  });

describe("report_payment_guard", () => {
  beforeEach(() => {
    mocks.reading = { id: "reading-1", status: "paid", four_pillars: {}, five_elements: {} };
    mocks.userWrites.length = 0;
    mocks.adminWrites.length = 0;
    mocks.rpc.mockReset().mockResolvedValue({ data: [{ balance_after: 10, refunded: 5 }], error: null });
    mocks.generateFullAnalysis.mockReset().mockResolvedValue({ summary: "ok" });
    mocks.generatePreview.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("refunds_stars_when_ai_analysis_fails", async () => {
    mocks.generateFullAnalysis.mockRejectedValue(new Error("provider down"));

    const response = await analyze(request());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ refunded: 5 });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("refund_failed_report", {
      p_user_id: "user-1",
      p_reading_id: "reading-1",
      p_reason: "analysis_failed",
      p_stale_seconds: null,
    });
  });

  it("completes_with_server_privileges_and_without_refund", async () => {
    const response = await analyze(request());

    expect(response.status).toBe(200);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.userWrites).toEqual([]);
    expect(mocks.adminWrites.map((values) => values.status)).toEqual(["generating", "completed"]);
  });

  it("refunds_only_stale_reports_that_are_still_generating", async () => {
    mocks.reading.status = "generating";

    const response = await analyze(request());

    expect(response.status).toBe(409);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "refund_failed_report",
      expect.objectContaining({ p_stale_seconds: 900 }),
    );
    expect(mocks.generateFullAnalysis).not.toHaveBeenCalled();
  });

  it("does_not_reset_a_paid_report_to_preview", async () => {
    const response = await preview(request());

    expect(response.status).toBe(409);
    expect(mocks.generatePreview).not.toHaveBeenCalled();
    expect(mocks.adminWrites).toEqual([]);
  });

  it("does_not_grant_users_write_access_to_payment_columns", () => {
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/202612250010_report_payment_guard_and_refund.sql"),
      "utf8",
    );
    const grants = migration.match(/^grant (insert|update) \([^)]*\)/gm)?.join("\n") ?? "";
    const updateGrant = migration.match(/^grant update \([^)]*\)/m)?.[0] ?? "";

    expect(migration).toContain("revoke insert, update on public.saju_readings from anon, authenticated");
    expect(migration).toContain("revoke insert, update on public.saju_compatibilities from anon, authenticated");
    expect(grants).not.toMatch(/full_analysis|chat_credits|paddle_transaction_id|pdf_url|\banalysis\b/);
    expect(updateGrant).not.toMatch(/\bstatus\b|user_id/);
  });
});
