-- Migration 043: only the owner can remove admins.
--
-- Adds admins.is_owner. Only an owner may delete rows from admins, and an
-- owner's own row can't be deleted at all (so the owner can't be locked out).
-- Nobody can make themselves owner through the API: inserts must have
-- is_owner = false and there is no update policy on admins.
--
-- The owner is set once with SQL in the Supabase dashboard (not stored here):
--   update admins set is_owner = true
--   where user_id = (select id from auth.users where email = '<owner email>');
-- Idempotent, so it can be re-run safely.

alter table admins add column if not exists is_owner boolean not null default false;

create or replace function private.is_owner(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$ select exists (select 1 from admins where user_id = p_user and is_owner) $$;
revoke all on function private.is_owner(uuid) from public;
grant execute on function private.is_owner(uuid) to authenticated, service_role;

drop policy if exists "admins delete admins" on admins;
drop policy if exists "owner deletes admins" on admins;
create policy "owner deletes admins" on admins for delete to authenticated
  using ((select private.is_owner((select auth.uid()))) and not is_owner);

drop policy if exists "admins insert admins" on admins;
create policy "admins insert admins" on admins for insert to authenticated
  with check ((select private.is_admin((select auth.uid()))) and not is_owner);
