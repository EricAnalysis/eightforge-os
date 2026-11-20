-- Gate 3 F-3 monetary upgrade control, part 2 of 2. Run on the same DISPOSABLE
-- database after verify-gate3-monetary-upgrade-pre.sql and then migration
-- 20261117220000_gate3_monetary_claim_completeness.sql. Checks that generations
-- that verified a truncated amount stop serving (history kept), that a retry or
-- a regeneration under the current rule withholds it, and that the exact amount
-- keeps its authority.
\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.mu_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.f(p text) RETURNS public.mu_upgrade_fixture LANGUAGE sql STABLE AS $$ SELECT * FROM public.mu_upgrade_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.status(p text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT max(publication_status) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f(p)).id) $$;
-- A new A1 publication of the document's current blob (one changed diagnostic).
CREATE FUNCTION pg_temp.advance(p text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_r record; v_p record; v_doc uuid := (pg_temp.f(p)).id;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = v_doc;
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = v_doc;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics}', '{"monetary_regeneration":true}'), v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = v_doc AND e.field_key IS NULL),
    v_target.id, NULL, NULL, NULL, 'mu:advance:' || p, 'monetary_regeneration');
  RETURN v_p.publication_id;
END $$;

DO $$
DECLARE v_g record; v_pub uuid; v_refused boolean; v_verdict text; v_revoked text; v_k text;
BEGIN
  -- MU1: the upgrade scan revoked exactly the three truncated generations.
  SELECT string_agg(f.k || '=' || array_to_string(r.field_keys, '+') || '@' || r.revoked_by_migration, ',' ORDER BY f.k) INTO v_revoked
    FROM extraction_authority_private.a2_d1_revoked_generations r
    JOIN public.mu_upgrade_fixture f ON f.generation = r.generation_id;
  IF v_revoked IS DISTINCT FROM
      'mu_invoice=total_amount@20261117220000_gate3_monetary_claim_completeness,'
      || 'mu_partial=nte_amount@20261117220000_gate3_monetary_claim_completeness,'
      || 'mu_scaled=nte_amount@20261117220000_gate3_monetary_claim_completeness' THEN
    RAISE EXCEPTION 'MU1 revoked set: %', v_revoked;
  END IF;
  IF (SELECT count(*) FROM public.source_output_generation_candidates c
       JOIN public.mu_upgrade_fixture f ON f.generation = c.generation_id
       WHERE f.k IN ('mu_scaled', 'mu_partial', 'mu_invoice') AND c.evidence_verdict = 'verified') <> 3 THEN
    RAISE EXCEPTION 'MU1 pre-fix candidate history changed';
  END IF;
  RAISE NOTICE 'MU1_UPGRADE_REVOKES_TRUNCATED_MONETARY_GENERATIONS_HISTORY_KEPT=PASS %', v_revoked;

  -- MU2: revoked generations serve nothing; the exact amount keeps serving.
  FOREACH v_k IN ARRAY ARRAY['mu_scaled', 'mu_partial', 'mu_invoice'] LOOP
    IF pg_temp.status(v_k) IS DISTINCT FROM 'stale' THEN
      RAISE EXCEPTION 'MU2 % not stale: %', v_k, pg_temp.status(v_k);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.mu_upgrade_fixture f
       CROSS JOIN LATERAL public.read_a2_scoped_document_facts(pg_temp.org(), f.id) s
       WHERE f.k IN ('mu_scaled', 'mu_partial', 'mu_invoice') AND (s.fact_scope IS NOT NULL OR s.document_coverage <> 'nonserving')) THEN
    RAISE EXCEPTION 'MU2 scoped reader still serves a revoked generation';
  END IF;
  IF pg_temp.status('mu_exact') IS DISTINCT FROM 'complete'
     OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f('mu_exact')).id)
         WHERE field_key = 'nte_amount' AND field_value_number = 5000000) <> 1 THEN
    RAISE EXCEPTION 'MU2 exact amount lost its authority';
  END IF;
  RAISE NOTICE 'MU2_REVOKED_NONSERVING_EXACT_AMOUNT_KEEPS_AUTHORITY=PASS';

  -- MU3: retry of the revoked partial generation withholds the scaled amount.
  SELECT * INTO v_g FROM public.retry_evidence_qualified_normalization(pg_temp.org(), (pg_temp.f('mu_partial')).id,
    (pg_temp.f('mu_partial')).publication, (pg_temp.f('mu_partial')).generation, 'mu:retry:partial', (pg_temp.f('mu_partial')).candidates);
  SELECT c.evidence_verdict || ':' || coalesce(c.withholding_reason, '-') INTO v_verdict
    FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id AND c.fact->>'field_key' = 'nte_amount';
  IF v_verdict IS DISTINCT FROM 'pending:claim_derived_value_unsupported' OR pg_temp.status('mu_partial') = 'stale'
     OR EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts(pg_temp.org(), (pg_temp.f('mu_partial')).id)
        WHERE field_key = 'nte_amount' AND fact_scope <> 'withheld') THEN
    RAISE EXCEPTION 'MU3 retry: nte % status %', v_verdict, pg_temp.status('mu_partial');
  END IF;
  RAISE NOTICE 'MU3_RETRY_WITHHOLDS_TRUNCATED_AMOUNT=PASS nte_amount=% status=%', v_verdict, pg_temp.status('mu_partial');

  -- MU4: a revoked complete generation cannot be retried; it regenerates
  -- through a new A1 publication and the amount is withheld there.
  v_refused := false;
  BEGIN
    PERFORM public.retry_evidence_qualified_normalization(pg_temp.org(), (pg_temp.f('mu_scaled')).id,
      (pg_temp.f('mu_scaled')).publication, (pg_temp.f('mu_scaled')).generation, 'mu:retry:scaled', (pg_temp.f('mu_scaled')).candidates);
  EXCEPTION WHEN SQLSTATE '55000' THEN v_refused := SQLERRM = 'A2 retry requires a non-complete prior generation';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'MU4 retry of a complete generation was not refused as expected'; END IF;
  FOREACH v_k IN ARRAY ARRAY['mu_scaled', 'mu_invoice'] LOOP
    v_pub := pg_temp.advance(v_k);
    SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), (pg_temp.f(v_k)).id, v_pub,
      'mu:regenerate:' || v_k, (pg_temp.f(v_k)).candidates);
    IF pg_temp.status(v_k) = 'stale' OR pg_temp.status(v_k) = 'complete'
       OR EXISTS (SELECT 1 FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id
          AND c.evidence_verdict = 'verified') THEN
      RAISE EXCEPTION 'MU4 regeneration of %: status %', v_k, pg_temp.status(v_k);
    END IF;
  END LOOP;
  RAISE NOTICE 'MU4_COMPLETE_REVOKED_REGENERATES_VIA_A1_AMOUNT_WITHHELD=PASS scaled=% invoice=%',
    pg_temp.status('mu_scaled'), pg_temp.status('mu_invoice');
  -- MU5: nothing new was revoked by the post-upgrade writes.
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations) <> 3 THEN
    RAISE EXCEPTION 'MU5 revocation ledger grew';
  END IF;
  RAISE NOTICE 'MU5_LEDGER_STABLE_AFTER_UPGRADE=PASS';
END $$;
