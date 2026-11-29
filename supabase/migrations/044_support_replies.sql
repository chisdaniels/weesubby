-- Migration 044: admins reply to support tickets from inside WeeSubby.
--
-- support_ticket_replies keeps each reply (the reply-support-ticket Edge
-- Function saves it and emails it to the person). support_tickets.replied_at
-- marks a ticket as answered: unanswered open tickets sit in Admin → Users →
-- Support; answered ones live under the person's email.
-- Idempotent, so it can be re-run safely.

alter table support_tickets add column if not exists replied_at timestamptz;

create table if not exists support_ticket_replies (
  id         bigint generated always as identity primary key,
  ticket_id  bigint not null references support_tickets(id) on delete cascade,
  admin_id   uuid references auth.users(id) on delete set null,
  admin_email text,
  body       text not null check (length(trim(body)) > 0 and length(body) <= 5000),
  emailed    boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists support_ticket_replies_ticket_idx on support_ticket_replies(ticket_id);

alter table support_ticket_replies enable row level security;

-- Admins read replies. Writes go through the Edge Function (service role),
-- so there are no insert/update/delete policies.
drop policy if exists "admins read support replies" on support_ticket_replies;
create policy "admins read support replies" on support_ticket_replies for select to authenticated
  using ((select private.is_admin((select auth.uid()))));

grant select on support_ticket_replies to authenticated;
