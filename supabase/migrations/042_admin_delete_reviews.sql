-- Migration 042: let admins delete any review (e.g. a false or abusive one).
--
-- Customers could already delete their own reviews (migration 015). The
-- reviews_update_contractor_stats trigger recalculates the contractor's
-- rating and review count after the delete.
-- Idempotent, so it can be re-run safely.

drop policy if exists "admins delete reviews" on reviews;
create policy "admins delete reviews" on reviews
  for delete using ((select private.is_admin((select auth.uid()))));
