import type { PaddleAdjustmentPayload } from "./webhook";

export type PaddleStarAdjustment =
  | { action: "reclaim" | "restore"; adjustmentId: string; transactionId: string }
  | { action: "ignore" }
  | { action: "review"; adjustmentId: string; transactionId: string };

/** 환불·분쟁 이벤트에서 별을 회수할지, 돌려줄지, 사람이 볼지 정한다. */
export function resolvePaddleStarAdjustment({ data }: PaddleAdjustmentPayload): PaddleStarAdjustment {
  const target = { adjustmentId: data.id, transactionId: data.transaction_id };

  if (data.action === "chargeback" && data.status === "reversed") {
    return { action: "restore", ...target, adjustmentId: `${data.id}:reversed` };
  }
  if (data.status !== "approved") return { action: "ignore" };
  if (data.action === "chargeback_reverse") return { action: "restore", ...target };
  if (data.action !== "refund" && data.action !== "chargeback") return { action: "ignore" };

  const isFull = data.type === "full"
    || (Boolean(data.items?.length) && data.items!.every((item) => item.type === "full"));
  return { action: isFull ? "reclaim" : "review", ...target };
}
