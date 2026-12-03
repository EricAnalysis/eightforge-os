-- D-1 (V1 ForgeWing self-improvement acceptance, 2026-12-03): the
-- reviewed-summary CHECK added by 20261202183941 did not enforce. With
-- reviewed_summary NULL, `char_length(btrim(NULL)) BETWEEN 1 AND 500` is NULL,
-- the whole expression is NULL, and Postgres accepts a CHECK that evaluates to
-- NULL. An operator-reported improvement could therefore be routed to
-- engineering with no reviewer summary at all.
--
-- The replacement is evaluated with IS TRUE so NULL can never pass. A routed
-- operator request needs a non-null summary of at most 500 characters that
-- contains at least one non-whitespace character. The whitespace set is the
-- ECMAScript \s set the application uses, written out explicitly so the result
-- does not depend on the database locale. Every other triage row must leave
-- reviewed_summary NULL, as before.
--
-- Forward-only and non-destructive. Triage rows are append-only, so a row that
-- violates the corrected rule cannot be repaired in place, and nothing is
-- backfilled. If any such row exists, the migration fails loudly and lists the
-- count; the fix is a human decision, not fabricated text.

DO $d1$
DECLARE
  v_violations bigint;
BEGIN
  SELECT count(*) INTO v_violations
  FROM public.improvement_signal_triage_reviews
  WHERE (CASE
    WHEN signal_kind = 'operator_reported_improvement' AND disposition = 'route_to_engineering'
      THEN reviewed_summary IS NOT NULL
        AND char_length(reviewed_summary) <= 500
        AND reviewed_summary ~ '[^\t\n\v\f\r    -     　﻿]'
    ELSE reviewed_summary IS NULL
  END) IS NOT TRUE;
  IF v_violations > 0 THEN
    RAISE EXCEPTION 'D-1: % improvement triage row(s) violate the reviewed-summary rule; resolve by human re-triage, not backfill', v_violations
      USING ERRCODE = '23514';
  END IF;
END
$d1$;

ALTER TABLE public.improvement_signal_triage_reviews
  DROP CONSTRAINT improvement_signal_triage_reviewed_summary_check,
  ADD CONSTRAINT improvement_signal_triage_reviewed_summary_check CHECK ((CASE
    WHEN signal_kind = 'operator_reported_improvement' AND disposition = 'route_to_engineering'
      THEN reviewed_summary IS NOT NULL
        AND char_length(reviewed_summary) <= 500
        AND reviewed_summary ~ '[^\t\n\v\f\r    -     　﻿]'
    ELSE reviewed_summary IS NULL
  END) IS TRUE);
