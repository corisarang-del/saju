import { createAdminClient } from "@/utils/supabase/admin";

const SIGNUP_BONUS_STARS = 3;

/**
 * 별 잔액을 읽는다. 처음 온 회원이면 가입 보너스를 먼저 넣는다.
 * 사용자 권한으로는 별을 쓸 수 없어(RLS) 서버 권한을 사용한다. userId는 로그인 세션에서 온 값이어야 한다.
 */
export async function getStarBalance(userId: string): Promise<number> {
  const admin = createAdminClient();
  const read = () => admin.from("user_stars").select("balance").eq("user_id", userId).maybeSingle();

  let { data, error } = await read();
  if (!data && !error) {
    ({ error } = await admin
      .from("user_stars")
      .upsert({ user_id: userId, balance: SIGNUP_BONUS_STARS }, { onConflict: "user_id", ignoreDuplicates: true }));
    if (!error) ({ data, error } = await read());
  }

  if (error) console.error("[stars] 잔액 조회 실패:", error);
  return data?.balance ?? 0;
}
