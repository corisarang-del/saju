-- 1) 로그인 사용자가 결제 상태·분석 결과·크레딧을 직접 바꾸지 못하게 한다.
-- RLS 정책은 행만 가리고 칸은 가리지 않으므로, 사용자가 쓸 수 있는 칸을 권한으로 정한다.
-- status, full_analysis, chat_credits 등은 서버(service_role)만 바꾼다.

revoke insert, update on public.saju_readings from anon, authenticated;

grant insert (
  user_id, name, gender,
  birth_year, birth_month, birth_day, birth_hour, birth_minute,
  is_lunar, is_leap_month, birth_city, concerns,
  four_pillars, five_elements, character_id, status
) on public.saju_readings to authenticated;

grant update (
  name, gender,
  birth_year, birth_month, birth_day, birth_hour, birth_minute,
  is_lunar, is_leap_month, birth_city, concerns,
  four_pillars, five_elements, character_id, title, chat_used, updated_at
) on public.saju_readings to authenticated;

drop policy if exists "Users can insert own saju readings" on public.saju_readings;
create policy "Users can insert own saju readings"
on public.saju_readings
for insert
to authenticated
with check ((select auth.uid()) = user_id and status = 'pending');

revoke insert, update on public.saju_compatibilities from anon, authenticated;

grant insert (
  user_id, reading_id, partner_name, partner_gender,
  partner_birth_year, partner_birth_month, partner_birth_day,
  partner_birth_hour, partner_birth_minute,
  partner_is_lunar, partner_is_leap_month,
  partner_four_pillars, partner_five_elements, status
) on public.saju_compatibilities to authenticated;

drop policy if exists "Users can update own compatibilities" on public.saju_compatibilities;

drop policy if exists "Users can insert own compatibilities" on public.saju_compatibilities;
create policy "Users can insert own compatibilities"
on public.saju_compatibilities
for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and status = 'pending'
  and exists (
    select 1
    from public.saju_readings readings
    where readings.id = reading_id
      and readings.user_id = (select auth.uid())
  )
);

-- 2) 끝나지 못한 리포트의 별을 돌려주고 failed로 바꾼다.
-- 실제로 차감된 만큼만 돌려주므로 여러 번 불러도 한 번만 환불된다.
-- p_stale_seconds를 주면 그 시간 동안 변화가 없던 리포트만 처리한다.

create or replace function public.refund_failed_report(
  p_user_id uuid,
  p_reading_id uuid,
  p_reason text,
  p_stale_seconds integer default null
)
returns table(balance_after integer, refunded integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_updated_at timestamptz;
  v_refund integer;
  v_balance integer;
begin
  select status, updated_at
    into v_status, v_updated_at
    from public.saju_readings
   where id = p_reading_id
     and user_id = p_user_id
   for update;

  if v_status is null then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if v_status not in ('paid', 'generating')
    or (p_stale_seconds is not null
        and v_updated_at > now() - make_interval(secs => p_stale_seconds))
  then
    return query
      select coalesce((select balance from public.user_stars where user_id = p_user_id), 0), 0;
    return;
  end if;

  select greatest(-coalesce(sum(amount), 0), 0)::integer
    into v_refund
    from public.star_transactions
   where user_id = p_user_id
     and reading_id = p_reading_id
     and type in ('report', 'report_refund');

  update public.user_stars
     set balance = balance + v_refund
   where user_id = p_user_id
  returning balance into v_balance;

  if v_refund > 0 then
    insert into public.star_transactions (
      user_id, amount, balance_after, type, reading_id, product_type
    )
    values (
      p_user_id, v_refund, v_balance, 'report_refund', p_reading_id, left(p_reason, 80)
    );
  end if;

  update public.saju_readings
     set status = 'failed'
   where id = p_reading_id;

  return query select coalesce(v_balance, 0), v_refund;
end;
$$;

revoke execute on function public.refund_failed_report(uuid, uuid, text, integer) from public;
revoke execute on function public.refund_failed_report(uuid, uuid, text, integer) from anon;
revoke execute on function public.refund_failed_report(uuid, uuid, text, integer) from authenticated;
grant execute on function public.refund_failed_report(uuid, uuid, text, integer) to service_role;

notify pgrst, 'reload schema';
