-- Rollback of 20261210010000_validation_run_atomic_publication.
--
-- Run ONLY after the application that calls publish_validation_run has been
-- reverted (the previous application writes the validation tables directly as
-- service_role and never reads the objects dropped here). Run it as one
-- transaction:
--
--   psql --single-transaction -v ON_ERROR_STOP=1 -f scripts/sql/rollback-20261210010000-validation-run-atomic-publication.sql
--
-- It contains no BEGIN/COMMIT so a qualification script can run it inside its
-- own transaction (scripts/sql/verify-validation-run-atomic-publication-rollback.sql).
--
-- What it removes: the publication, claim and input-read functions, and the
-- authority triggers (restoring the previous member write permissions exactly
-- as the existing RLS policies define them).
--
-- What it keeps, untouched: every row of project_validation_publications (the
-- recorded outcomes: published, refused as superseded, downstream status and
-- attempts), every row of project_validation_publication_changes (created,
-- carried and resolved findings, and the evidence each carried finding
-- replaced), and every activity event the publications wrote. No row is
-- deleted, and no outcome, status, attempt count, error or history value is
-- changed; only outstanding downstream claims (process leases of the reverted
-- application) are cleared. Both tables stay readable by service_role only;
-- nothing writes them after rollback. The widened
-- activity_events_event_type_check (validation_finding_resolved and
-- validation_finding_changed) is kept. Narrowing it would invalidate the
-- events already recorded. The previous application emits the same two event
-- types, which the narrow constraint rejected.
--
-- Runs still 'running' when the application was reverted stay 'running'
-- (the previous application does not reap them); they publish nothing.
--
-- Re-enabling after a rollback is a new forward migration that recreates the
-- functions and triggers against the retained tables; it must not recreate the
-- tables.
SET LOCAL lock_timeout = '10s';

DROP TRIGGER IF EXISTS projects_validation_publication_authority ON public.projects;
DROP TRIGGER IF EXISTS project_validation_runs_publication_authority ON public.project_validation_runs;
DROP TRIGGER IF EXISTS project_validation_findings_publication_authority ON public.project_validation_findings;
DROP TRIGGER IF EXISTS project_validation_evidence_publication_authority ON public.project_validation_evidence;
DROP FUNCTION IF EXISTS public.enforce_validation_publication_authority();

DROP FUNCTION IF EXISTS public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb);
DROP FUNCTION IF EXISTS public.claim_validation_downstream(uuid, text, integer);
DROP FUNCTION IF EXISTS public.check_validation_downstream_claim(uuid, uuid);
DROP FUNCTION IF EXISTS public.record_validation_downstream_outcome(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.mark_validation_inputs_read(uuid, uuid);

-- Outstanding claims belong to processes of the reverted application.
UPDATE public.project_validation_publications
   SET downstream_claim_token = NULL, downstream_claimed_until = NULL, downstream_claimed_by = NULL
 WHERE downstream_claim_token IS NOT NULL;

COMMENT ON TABLE public.project_validation_publications IS
  'RETAINED AFTER ROLLBACK of 20261210010000: recorded validation publication outcomes. Read-only (no writer remains).';
COMMENT ON TABLE public.project_validation_publication_changes IS
  'RETAINED AFTER ROLLBACK of 20261210010000: validation publication change and evidence replacement history. Read-only (no writer remains).';
