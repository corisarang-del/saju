import { createAdminClient } from "@/utils/supabase/admin";

/** 새로 가입한 회원과 초대한 회원에게 별을 1개씩 준다. 같은 회원에게는 한 번만 지급된다. */
export async function grantReferralReward(newUserId: string, code: string): Promise<void> {
  const { data, error } = await createAdminClient().rpc("grant_referral_reward", {
    p_referred_id: newUserId,
    p_code: code,
  });

  if (error) {
    console.error("[referral] 보상 지급 실패:", error);
  } else if (data !== "granted") {
    console.warn("[referral] 보상을 지급하지 않음:", data);
  }
}
