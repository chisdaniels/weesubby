-- Migration 045: only admins can delete reviews.
--
-- Removes the "customers delete own reviews" policy from migration 015, which
-- the app used to clear a customer's review when they reopened a job. Reopening
-- now keeps the review, so admins (migration 042) are the only ones who can
-- remove one. Contractors never could.
-- Idempotent, so it can be re-run safely.

drop policy if exists "customers delete own reviews" on reviews;
