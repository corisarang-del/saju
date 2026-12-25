-- 1) 초대 보상: 기록과 별 지급을 한 번에 처리한다.
-- 두 테이블은 코드에서 쓰지만 마이그레이션에 없었다. 운영 DB에 이미 있으면 그대로 둔다.

create table if not exists public.referral_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  code text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references auth.users(id) on delete cascade,
  referred_id uuid not null unique references auth.users(id) on delete cascade,
  referral_code_id uuid not null references public.referral_codes(id) on delete cascade,
  status text not null,
  reward_given boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.referral_codes enable row level security;
alter table public.referrals enable row level security;

drop policy if exists "Users can read own referral code" on public.referral_codes;
create policy "Users can read own referral code"
on public.referral_codes for select to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can create own referral code" on public.referral_codes;
create policy "Users can create own referral code"
on public.referral_codes for insert to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can read own referrals" on public.referrals;
create policy "Users can read own referrals"
on public.referrals for select to authenticated
using ((select auth.uid()) = referrer_id);

-- 초대 기록은 아래 함수로만 남긴다.
revoke insert, update, delete on public.referrals from anon, authenticated;

create or replace function public.grant_referral_reward(p_referred_id uuid, p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code public.referral_codes%rowtype;
  v_user_id uuid;
  v_balance integer;
begin
  select * into v_code from public.referral_codes where code = p_code;
  if not found then
    return 'invalid_code';
  end if;
  if v_code.user_id = p_referred_id then
    return 'self';
  end if;

  insert into public.user_stars (user_id, balance)
  values (p_referred_id, 3), (v_code.user_id, 3)
  on conflict (user_id) do nothing;

  -- 같은 사람의 동시 요청은 여기서 줄을 선다.
  perform 1 from public.user_stars where user_id = p_referred_id for update;
  if exists (select 1 from public.referrals where referred_id = p_referred_id) then
    return 'already';
  end if;

  insert into public.referrals (referrer_id, referred_id, referral_code_id, status, reward_given)
  values (v_code.user_id, p_referred_id, v_code.id, 'completed', true);

  foreach v_user_id in array array[p_referred_id, v_code.user_id] loop
    update public.user_stars set balance = balance + 1
     where user_id = v_user_id
    returning balance into v_balance;

    insert into public.star_transactions (user_id, amount, balance_after, type, product_type)
    values (v_user_id, 1, v_balance, 'referral', 'referral');
  end loop;

  return 'granted';
end;
$$;

revoke execute on function public.grant_referral_reward(uuid, text) from public, anon, authenticated;
grant execute on function public.grant_referral_reward(uuid, text) to service_role;

-- 2) Paddle 전액 환불·결제 취소 분쟁이 확정되면 지급한 별을 회수하고, 분쟁이 뒤집히면 돌려준다.

create table if not exists public.paddle_star_adjustments (
  adjustment_id text primary key,
  transaction_id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount integer not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_paddle_star_adjustments_transaction
  on public.paddle_star_adjustments(transaction_id);

alter table public.paddle_star_adjustments enable row level security;
revoke all on public.paddle_star_adjustments from anon, authenticated;
grant all on public.paddle_star_adjustments to service_role;

-- 이미 쓴 별은 회수할 수 없으므로 남은 별까지만 회수하고, 모자란 개수를 shortfall로 알려준다.
create or replace function public.apply_paddle_star_adjustment(
  p_adjustment_id text,
  p_transaction_id text,
  p_restore boolean
)
returns table(result text, amount integer, shortfall integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_purchase public.star_transactions%rowtype;
  v_balance integer;
  v_reclaimed integer;
  v_amount integer;
  v_shortfall integer := 0;
begin
  select * into v_purchase
    from public.star_transactions t
   where t.paddle_transaction_id = p_transaction_id and t.type = 'purchase';
  if not found then
    return query select 'purchase_not_found'::text, 0, 0;
    return;
  end if;

  select s.balance into v_balance
    from public.user_stars s
   where s.user_id = v_purchase.user_id
   for update;

  if exists (select 1 from public.paddle_star_adjustments a where a.adjustment_id = p_adjustment_id) then
    return query select 'duplicate'::text, 0, 0;
    return;
  end if;

  select coalesce(-sum(a.amount), 0) into v_reclaimed
    from public.paddle_star_adjustments a
   where a.transaction_id = p_transaction_id;

  if p_restore then
    v_amount := v_reclaimed;
  else
    v_amount := -least(v_balance, v_purchase.amount - v_reclaimed);
    v_shortfall := v_purchase.amount - v_reclaimed + v_amount;
  end if;

  insert into public.paddle_star_adjustments (adjustment_id, transaction_id, user_id, amount)
  values (p_adjustment_id, p_transaction_id, v_purchase.user_id, v_amount);

  if v_amount <> 0 then
    update public.user_stars s set balance = s.balance + v_amount
     where s.user_id = v_purchase.user_id
    returning s.balance into v_balance;

    insert into public.star_transactions (user_id, amount, balance_after, type, product_type)
    values (
      v_purchase.user_id, v_amount, v_balance,
      case when p_restore then 'purchase_refund_reversed' else 'purchase_refund' end,
      v_purchase.product_type
    );
  end if;

  return query select 'applied'::text, v_amount, v_shortfall;
end;
$$;

revoke execute on function public.apply_paddle_star_adjustment(text, text, boolean) from public, anon, authenticated;
grant execute on function public.apply_paddle_star_adjustment(text, text, boolean) to service_role;

-- 3) Paddle 구독 이벤트는 순서대로 오지 않는다. 저장된 것보다 오래된 이벤트의 변경은 무시한다.

alter table public.user_memberships add column if not exists last_event_at timestamptz null;

create or replace function public.skip_stale_membership_event()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.last_event_at < old.last_event_at then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists skip_stale_membership_event on public.user_memberships;
create trigger skip_stale_membership_event
before update on public.user_memberships
for each row
execute function public.skip_stale_membership_event();

notify pgrst, 'reload schema';
