-- Run after migration 320000 on the same disposable checkpoint database.
-- Keep earlier revocations immutable and re-establish valid authority through
-- the ordinary A1 promotion path.
\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sa_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.f(p text) RETURNS public.sa_upgrade_fixture LANGUAGE sql STABLE AS $$ SELECT * FROM public.sa_upgrade_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.status(p text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT max(publication_status) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f(p)).id) $$;
CREATE FUNCTION pg_temp.advance(p text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_r record; v_p record; v_doc uuid := (pg_temp.f(p)).id;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = v_doc;
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = v_doc;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics}', '{"semantic_scope_regeneration_320000":true}'), v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = v_doc AND e.field_key IS NULL),
    v_target.id, NULL, NULL, NULL, 'scope:advance:320000:' || p, 'semantic_regeneration');
  RETURN v_p.publication_id;
END $$;
DO $$
DECLARE
  f record;
  v_revocation text;
  v_field_keys text[];
  v_original_generation_status text;
  v_current_status text;
  v_served integer;
  v_original_verified integer;
  v_new_pub uuid;
  v_new_gen record;
  v_new_verdict text;
  v_new_reason text;
BEGIN
  FOR f IN SELECT * FROM public.sa_upgrade_fixture WHERE k <> 'org' ORDER BY k LOOP
    SELECT r.revoked_by_migration, r.field_keys INTO v_revocation, v_field_keys
      FROM extraction_authority_private.a2_d1_revoked_generations r WHERE r.generation_id = f.generation;
    SELECT g.status INTO v_original_generation_status
      FROM public.source_output_generations g WHERE g.id = f.generation;
    SELECT count(*) INTO v_original_verified
      FROM public.source_output_generation_candidates c
     WHERE c.generation_id = f.generation AND c.evidence_verdict = 'verified'
       AND c.evidence_ref = f.candidates->0->>'evidence_ref'
       AND c.fact->>'field_value_number' = '410000';
    v_current_status := pg_temp.status(f.k);
    SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(), f.id)
     WHERE field_key = f.field;
    IF f.revoked THEN
      IF v_revocation IS DISTINCT FROM '20261117320000_v1_semantic_claim_scope'
         OR v_field_keys IS DISTINCT FROM ARRAY[f.field] OR v_original_verified <> 1
         OR v_current_status IS DISTINCT FROM 'stale' OR v_served <> 0 THEN
        RAISE EXCEPTION '%: unsafe original generation not revoked with evidence kept: %/%/%/%',
          f.k, v_revocation, v_original_verified, v_current_status, v_served;
      END IF;
    ELSIF v_original_generation_status = 'complete' THEN
      IF v_revocation IS DISTINCT FROM '20261117310000_v1_acceptance_gaps'
         OR v_original_verified <> 1 OR v_current_status IS DISTINCT FROM 'stale' OR v_served <> 0 THEN
        RAISE EXCEPTION '%: earlier revocation or verified evidence changed: %/%/%/%',
          f.k, v_revocation, v_original_verified, v_current_status, v_served;
      END IF;
    ELSIF v_original_generation_status IS DISTINCT FROM 'pending_evidence_review'
       OR v_revocation IS NOT NULL OR v_original_verified <> 0
       OR v_current_status IS DISTINCT FROM 'pending_evidence_review' OR v_served <> 0 THEN
      RAISE EXCEPTION '%: a held prior checkpoint generation acquired authority: %/%/%/%',
        f.k, v_revocation, v_original_verified, v_current_status, v_served;
    END IF;
    RAISE NOTICE 'SCOPE_UPGRADE_ORIGINAL_%=PASS (ledger %, status %, evidence %)',
      f.k, v_revocation, v_current_status, v_original_verified;

    v_new_pub := pg_temp.advance(f.k);
    SELECT * INTO v_new_gen FROM public.promote_evidence_qualified_normalization(
      pg_temp.org(), f.id, v_new_pub, 'scope:regenerate:320000:' || f.k, f.candidates);
    SELECT c.evidence_verdict, c.withholding_reason INTO v_new_verdict, v_new_reason
      FROM public.source_output_generation_candidates c WHERE c.generation_id = v_new_gen.generation_id;
    v_current_status := pg_temp.status(f.k);
    SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(), f.id)
     WHERE field_key = f.field AND field_value_number = 410000;
    IF f.revoked THEN
      IF v_new_verdict IS DISTINCT FROM 'pending'
         OR v_new_reason IS DISTINCT FROM 'claim_role_unproven'
         OR v_current_status IS DISTINCT FROM 'pending_evidence_review' OR v_served <> 0 THEN
        RAISE EXCEPTION '%: unsupported ceiling served on republication, %/%/%/%',
          f.k, v_new_verdict, v_new_reason, v_current_status, v_served;
      END IF;
    ELSIF v_new_verdict IS DISTINCT FROM 'verified' OR v_new_reason IS NOT NULL
       OR v_current_status IS DISTINCT FROM 'complete' OR v_served <> 1 THEN
      RAISE EXCEPTION '%: aggregate ceiling failed to recover, %/%/%/%',
        f.k, v_new_verdict, v_new_reason, v_current_status, v_served;
    END IF;
    IF (SELECT r.revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations r
         WHERE r.generation_id = f.generation) IS DISTINCT FROM v_revocation THEN
      RAISE EXCEPTION '%: republication changed the old revocation', f.k;
    END IF;
    RAISE NOTICE 'SCOPE_UPGRADE_REPUBLICATION_%=PASS (%/%, served %)',
      f.k, v_new_verdict, v_current_status, v_served;
  END LOOP;
END $$;
