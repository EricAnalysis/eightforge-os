-- Source-scoped ForgeWing Extraction Investigation has its own qualification,
-- activation switch, per-organization daily budget, and content-free telemetry.
-- It must not spend Case Investigation's budget or inherit that capability's
-- qualification decision. This migration only widens closed workflow CHECKs;
-- existing rows satisfy both new constraints. It creates no authority writer,
-- table, grant, or provider access.

BEGIN;

ALTER TABLE public.forgewing_provider_call_reservations
  DROP CONSTRAINT forgewing_provider_call_reservations_recovery_type_check;

ALTER TABLE public.forgewing_provider_call_reservations
  ADD CONSTRAINT forgewing_provider_call_reservations_recovery_type_check
  CHECK (recovery_type IN (
    'priced_value_reading', 'project_ask', 'case_investigation', 'workflow_assessment',
    'extraction_shadow', 'extraction_recovery', 'extraction_investigation'
  ));

ALTER TABLE public.forgewing_provider_call_observations
  DROP CONSTRAINT forgewing_provider_call_observations_workflow_check;

ALTER TABLE public.forgewing_provider_call_observations
  ADD CONSTRAINT forgewing_provider_call_observations_workflow_check
  CHECK (workflow IN (
    'project_ask', 'workflow_assessment', 'case_investigation', 'priced_value_reading',
    'repository_plan_guidance', 'region_classification', 'table_continuation',
    'column_mapping', 'observation_arbitration', 'pricing_interpretation',
    'recovery_candidate_v2', 'extraction_investigation'
  ));

COMMIT;
