import { createAdminClient } from "@/utils/supabase/admin";

// 서버 최대 실행 시간보다 길게 잡아, 아직 돌고 있는 분석을 실패로 처리하지 않는다.
export const STALE_REPORT_SECONDS = 15 * 60;

/**
 * 끝나지 못한 리포트의 별을 돌려주고 failed로 바꾼다. 돌려준 별 개수를 반환한다.
 * 환불에 실패하면 상태를 그대로 두어 refundStaleReports가 나중에 다시 처리하게 한다.
 */
export async function refundFailedReport(input: {
  userId: string;
  readingId: string;
  reason: string;
  staleSeconds?: number;
}): Promise<number> {
  try {
    const { data, error } = await createAdminClient().rpc("refund_failed_report", {
      p_user_id: input.userId,
      p_reading_id: input.readingId,
      p_reason: input.reason,
      p_stale_seconds: input.staleSeconds ?? null,
    });
    if (error) throw error;

    const result = Array.isArray(data) ? data[0] : data;
    return Number(result?.refunded ?? 0);
  } catch (error) {
    console.error("[saju/report-refund] failed to refund report stars", {
      readingId: input.readingId,
      reason: input.reason,
      error,
    });
    return 0;
  }
}

/** 서버가 중간에 끊겨 결제된 채 멈춘 리포트를 찾아 환불한다. */
export async function refundStaleReports(userId: string): Promise<void> {
  const staleBefore = new Date(Date.now() - STALE_REPORT_SECONDS * 1000).toISOString();
  const { data } = await createAdminClient()
    .from("saju_readings")
    .select("id")
    .eq("user_id", userId)
    .in("status", ["paid", "generating"])
    .lt("updated_at", staleBefore);

  for (const reading of data ?? []) {
    await refundFailedReport({
      userId,
      readingId: reading.id,
      reason: "stale_report",
      staleSeconds: STALE_REPORT_SECONDS,
    });
  }
}
