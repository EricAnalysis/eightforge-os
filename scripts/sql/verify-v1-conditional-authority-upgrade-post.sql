\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('request.jwt.claim.role','service_role',true);
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.conditional_upgrade_evidence e JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id=e.generation_id) THEN RAISE EXCEPTION 'generation was not revoked'; END IF;
 IF EXISTS (SELECT 1 FROM public.conditional_upgrade_evidence e LEFT JOIN public.source_output_generation_candidates c ON c.generation_id=e.generation_id AND c.fact=e.fact WHERE c.generation_id IS NULL) THEN RAISE EXCEPTION 'history changed'; END IF;
 IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000100001','a0d17000-0000-4000-8000-000000100002') WHERE field_value_number IS NOT NULL) THEN RAISE EXCEPTION 'revoked ceiling remains served'; END IF;
 RAISE NOTICE 'CONDITIONAL_UPGRADE=PASS';
END $$;
ROLLBACK;
