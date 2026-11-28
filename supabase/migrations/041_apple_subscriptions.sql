-- Migration 041: WeeSubby Pro bought in the iPhone app (Apple, via RevenueCat).
--
-- contractor_billing now holds a contractor's Stripe subscription (website),
-- their Apple subscription (iPhone app), or both. The revenuecat-webhook and
-- stripe-webhook functions each update their own columns and then call
-- private.refresh_contractor_plan(), so an Apple subscription ending can't
-- switch off a live Stripe one, or the other way round.
-- Contractors given Pro by an admin have no billing row and are never touched.
-- Idempotent without removing anything, so it can be re-run safely.

alter table contractor_billing alter column stripe_customer_id drop not null;
alter table contractor_billing add column if not exists apple_product_id text;
alter table contractor_billing add column if not exists apple_expires_at timestamptz;
alter table contractor_billing add column if not exists apple_will_renew boolean;
alter table contractor_billing add column if not exists apple_updated_at timestamptz;

-- Pro while either subscription is live.
create or replace function private.refresh_contractor_plan(p_user uuid)
returns text
language plpgsql
security definer
set search_path = public, private, pg_catalog
as $$
declare
  b contractor_billing%rowtype;
  want text;
begin
  select * into b from contractor_billing where user_id = p_user;
  if not found then
    return null;
  end if;
  want := case
    when b.subscription_status in ('active', 'trialing', 'past_due') then 'pro'
    when b.apple_expires_at > now() then 'pro'
    else 'free'
  end;
  update contractors c
     set plan = want,
         plan_started_at = case
           when want = 'pro' and c.plan <> 'pro' then now()
           when want = 'free' then null
           else c.plan_started_at
         end
   where c.user_id = p_user;
  return want;
end;
$$;
revoke all on function private.refresh_contractor_plan(uuid) from public, anon, authenticated;
grant execute on function private.refresh_contractor_plan(uuid) to service_role;

-- Public wrapper so the Edge Functions (service role) can call it over the API.
create or replace function public.refresh_contractor_plan(p_user uuid)
returns text
language sql
security invoker
set search_path = public, private, pg_catalog
as $$ select private.refresh_contractor_plan(p_user) $$;
revoke all on function public.refresh_contractor_plan(uuid) from public, anon, authenticated;
grant execute on function public.refresh_contractor_plan(uuid) to service_role;

-- What the signed-in contractor's own billing looks like, for the Pricing page:
-- where they pay (stripe or apple) and when a cancelled plan ends.
create or replace function private.my_billing()
returns table (source text, cancels_at timestamptz)
language sql
stable
security definer
set search_path = public, private, pg_catalog
as $$
  select
    case
      when b.subscription_status in ('active', 'trialing', 'past_due') then 'stripe'
      when b.apple_expires_at > now() then 'apple'
      else null
    end,
    case
      when b.subscription_status in ('active', 'trialing', 'past_due') then b.cancel_at
      when b.apple_expires_at > now() and b.apple_will_renew = false then b.apple_expires_at
      else null
    end
  from contractor_billing b
  where b.user_id = auth.uid()
$$;
revoke all on function private.my_billing() from public, anon;
grant execute on function private.my_billing() to authenticated;

create or replace function public.my_billing()
returns table (source text, cancels_at timestamptz)
language sql
stable
security invoker
set search_path = public, private, pg_catalog
as $$ select * from private.my_billing() $$;
revoke all on function public.my_billing() from public, anon;
grant execute on function public.my_billing() to authenticated;
