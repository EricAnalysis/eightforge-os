-- `suppressed` is the system's outcome for a decision it no longer raises.
-- `resolved` and `dismissed` stay human outcomes. The status was allowed by
-- 20250314000000 and is already read as closed by the lifecycle function and
-- decision_feedback; the live status check no longer admitted it.
-- Additive: no row is rewritten, and historical records are unchanged.

ALTER TABLE public.decisions
  DROP CONSTRAINT IF EXISTS decisions_status_allowed_check;

ALTER TABLE public.decisions
  DROP CONSTRAINT IF EXISTS decisions_status_check;

ALTER TABLE public.decisions
  ADD CONSTRAINT decisions_status_check
  CHECK (status IN ('open', 'in_review', 'resolved', 'dismissed', 'suppressed'));
