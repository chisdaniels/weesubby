-- Migration 046: customer replies to support emails come back into WeeSubby.
--
-- support_ticket_replies now holds both sides of the conversation:
--   from_customer = false: an admin's reply (reply-support-ticket function)
--   from_customer = true:  the person's emailed answer, received by Resend and
--                          saved by the support-inbound-email function
-- A customer reply clears support_tickets.replied_at and reopens the ticket,
-- so it shows in Admin → Support as new again.
-- Idempotent, so it can be re-run safely.

alter table support_ticket_replies add column if not exists from_customer boolean not null default false;
alter table support_ticket_replies add column if not exists from_email text;
-- Resend's id for a received email, so a retried webhook isn't saved twice.
alter table support_ticket_replies add column if not exists inbound_email_id text;
create unique index if not exists support_ticket_replies_inbound_email_idx
  on support_ticket_replies(inbound_email_id) where inbound_email_id is not null;
