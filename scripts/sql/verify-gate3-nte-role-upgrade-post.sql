-- DRAFT (owner decision pending). Gate 3 NTE semantic-role upgrade control, part 2 of 2.
-- Run on the same DISPOSABLE database after verify-gate3-nte-role-upgrade-pre.sql
-- and then migration 20261117230000_gate3_nte_semantic_role.sql.
\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.nr_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.f(p text) RETURNS public.nr_upgrade_fixture LANGUAGE sql STABLE AS $$ SELECT * FROM public.nr_upgrade_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.status(p text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT max(publication_status) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f(p)).id) $$;
DO $$
DECLARE v_revoked text;
BEGIN
  SELECT string_agg(f.k || '=' || array_to_string(r.field_keys, '+') || '@' || r.revoked_by_migration, ',' ORDER BY f.k) INTO v_revoked
    FROM extraction_authority_private.a2_d1_revoked_generations r JOIN public.nr_upgrade_fixture f ON f.generation = r.generation_id;
  IF v_revoked IS DISTINCT FROM 'nr_bare=nte_amount@20261117230000_gate3_nte_semantic_role' THEN
    RAISE EXCEPTION 'NRU1 revoked set: %', v_revoked;
  END IF;
  IF (SELECT count(*) FROM public.source_output_generation_candidates c JOIN public.nr_upgrade_fixture f ON f.generation = c.generation_id
       WHERE f.k = 'nr_bare' AND c.evidence_verdict = 'verified') <> 1 THEN
    RAISE EXCEPTION 'NRU1 pre-rule candidate history changed';
  END IF;
  RAISE NOTICE 'NRU1_UPGRADE_REVOKES_UNBOUND_NTE_HISTORY_KEPT=PASS %', v_revoked;
  IF pg_temp.status('nr_bare') IS DISTINCT FROM 'stale'
     OR EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts(pg_temp.org(), (pg_temp.f('nr_bare')).id)
          WHERE fact_scope IS NOT NULL OR document_coverage <> 'nonserving') THEN
    RAISE EXCEPTION 'NRU2 bare NTE still served: %', pg_temp.status('nr_bare');
  END IF;
  IF pg_temp.status('nr_bound') IS DISTINCT FROM 'complete'
     OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f('nr_bound')).id)
         WHERE field_key = 'nte_amount' AND field_value_number = 150000) <> 1 THEN
    RAISE EXCEPTION 'NRU2 bound NTE lost its authority';
  END IF;
  RAISE NOTICE 'NRU2_UNBOUND_NONSERVING_BOUND_KEEPS_AUTHORITY=PASS';
END $$;
