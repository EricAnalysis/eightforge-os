-- Gate 3 D1 upgrade control, part 2 of 2. Run on the same DISPOSABLE database
-- after verify-gate3-d1-upgrade-pre.sql and then the migration
-- 20261117210000_gate3_d1_authority_closure.sql. Checks that generations
-- verified under pre-fix rules stop serving (and keep their history), that a
-- retry or a regeneration under the current rules withholds the D1 value, and
-- that the independently proven fact keeps its authority.
\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.d1_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.f(p text) RETURNS public.d1_upgrade_fixture LANGUAGE sql STABLE AS $$ SELECT * FROM public.d1_upgrade_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.status(p text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT max(publication_status) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f(p)).id) $$;
-- A new A1 publication of the document's current blob (one changed diagnostic),
-- the existing advance contract (as an analysis rerun's inspection write).
CREATE FUNCTION pg_temp.advance(p text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_r record; v_p record; v_doc uuid := (pg_temp.f(p)).id;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = v_doc;
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = v_doc;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics}', '{"d1_regeneration":true}'), v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = v_doc AND e.field_key IS NULL),
    v_target.id, NULL, NULL, NULL, 'up:advance:' || p, 'd1_regeneration');
  RETURN v_p.publication_id;
END $$;

DO $$
DECLARE v_g record; v_pub uuid; v_refused boolean; v_verdict text; v_revoked text;
BEGIN
  -- UP1: the upgrade scan revoked exactly the three pre-fix generations.
  SELECT string_agg(f.k || '=' || array_to_string(r.field_keys, '+'), ',' ORDER BY f.k) INTO v_revoked
    FROM extraction_authority_private.a2_d1_revoked_generations r
    JOIN public.d1_upgrade_fixture f ON f.generation = r.generation_id;
  IF v_revoked IS DISTINCT FROM 'up_form=owner_name,up_partial=owner_name,up_term=termination_clause' THEN
    RAISE EXCEPTION 'UP1 revoked set: %', v_revoked;
  END IF;
  -- History kept: the generations and their verified candidates are unchanged.
  IF (SELECT count(*) FROM public.source_output_generation_candidates c
       JOIN public.d1_upgrade_fixture f ON f.generation = c.generation_id
       WHERE f.k IN ('up_term', 'up_form', 'up_partial') AND c.evidence_verdict = 'verified') <> 4 THEN
    RAISE EXCEPTION 'UP1 pre-fix candidate history changed';
  END IF;
  RAISE NOTICE 'UP1_UPGRADE_REVOKES_PRE_FIX_D1_GENERATIONS_HISTORY_KEPT=PASS %', v_revoked;

  -- UP2: revoked generations serve nothing on any read path; the independent fact keeps serving.
  IF pg_temp.status('up_term') IS DISTINCT FROM 'stale' OR pg_temp.status('up_form') IS DISTINCT FROM 'stale'
     OR pg_temp.status('up_partial') IS DISTINCT FROM 'stale' THEN
    RAISE EXCEPTION 'UP2 revoked generations not stale: % % %', pg_temp.status('up_term'), pg_temp.status('up_form'), pg_temp.status('up_partial');
  END IF;
  IF EXISTS (SELECT 1 FROM public.d1_upgrade_fixture f
       CROSS JOIN LATERAL public.read_a2_scoped_document_facts(pg_temp.org(), f.id) s
       WHERE f.k IN ('up_term', 'up_form', 'up_partial') AND (s.fact_scope IS NOT NULL OR s.document_coverage <> 'nonserving')) THEN
    RAISE EXCEPTION 'UP2 scoped reader still serves a revoked generation';
  END IF;
  IF pg_temp.status('up_independent') IS DISTINCT FROM 'complete'
     OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f('up_independent')).id)
         WHERE field_key = 'nte_amount' AND field_value_number = 5000000) <> 1 THEN
    RAISE EXCEPTION 'UP2 independently proven fact lost its authority';
  END IF;
  RAISE NOTICE 'UP2_REVOKED_NONSERVING_INDEPENDENT_FACT_KEEPS_AUTHORITY=PASS';

  -- UP3: retry of the revoked partial generation re-classifies under current rules.
  SELECT * INTO v_g FROM public.retry_evidence_qualified_normalization(pg_temp.org(), (pg_temp.f('up_partial')).id,
    (pg_temp.f('up_partial')).publication, (pg_temp.f('up_partial')).generation, 'up:retry:partial', (pg_temp.f('up_partial')).candidates);
  SELECT c.evidence_verdict || ':' || coalesce(c.withholding_reason, '-') INTO v_verdict
    FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id AND c.fact->>'field_key' = 'owner_name';
  IF v_verdict IS DISTINCT FROM 'pending:claim_role_unproven' OR pg_temp.status('up_partial') = 'stale'
     OR EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts(pg_temp.org(), (pg_temp.f('up_partial')).id)
        WHERE field_key = 'owner_name' AND fact_scope <> 'withheld') THEN
    RAISE EXCEPTION 'UP3 retry: owner % status %', v_verdict, pg_temp.status('up_partial');
  END IF;
  RAISE NOTICE 'UP3_RETRY_WITHHOLDS_D1_VALUE=PASS owner_name=% status=%', v_verdict, pg_temp.status('up_partial');

  -- UP4: a revoked COMPLETE generation cannot be retried (existing contract)...
  v_refused := false;
  BEGIN
    PERFORM public.retry_evidence_qualified_normalization(pg_temp.org(), (pg_temp.f('up_form')).id,
      (pg_temp.f('up_form')).publication, (pg_temp.f('up_form')).generation, 'up:retry:form', (pg_temp.f('up_form')).candidates);
  EXCEPTION WHEN SQLSTATE '55000' THEN v_refused := SQLERRM = 'A2 retry requires a non-complete prior generation';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'UP4 retry of a complete generation was not refused as expected'; END IF;
  -- ...it regenerates through a new A1 publication; the D1 values are withheld there.
  FOR v_verdict IN SELECT unnest(ARRAY['up_form', 'up_term']) LOOP
    v_pub := pg_temp.advance(v_verdict);
    SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), (pg_temp.f(v_verdict)).id, v_pub,
      'up:regenerate:' || v_verdict, (pg_temp.f(v_verdict)).candidates);
    IF pg_temp.status(v_verdict) = 'stale' OR pg_temp.status(v_verdict) = 'complete'
       OR EXISTS (SELECT 1 FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id
          AND c.fact->>'field_key' IN ('owner_name', 'termination_clause') AND c.evidence_verdict = 'verified') THEN
      RAISE EXCEPTION 'UP4 regeneration of %: status %', v_verdict, pg_temp.status(v_verdict);
    END IF;
  END LOOP;
  -- The non-D1 form field keeps verifying after regeneration.
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts(pg_temp.org(), (pg_temp.f('up_form')).id)
       WHERE field_key = 'contract_number' AND fact_scope = 'verified_scoped') THEN
    RAISE EXCEPTION 'UP4 non-D1 form field lost its verification';
  END IF;
  RAISE NOTICE 'UP4_COMPLETE_REVOKED_REGENERATES_VIA_A1_D1_WITHHELD_NON_D1_KEPT=PASS form=% term=%',
    pg_temp.status('up_form'), pg_temp.status('up_term');
  -- UP5: nothing new was revoked by the post-upgrade writes (the guard prevents it).
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations) <> 3 THEN
    RAISE EXCEPTION 'UP5 revocation ledger grew';
  END IF;
  RAISE NOTICE 'UP5_LEDGER_STABLE_AFTER_UPGRADE=PASS';
END $$;
