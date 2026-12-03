-- V1 final authority acceptance (V1-B1), upgrade control, part 2 of 2.
-- Run on the same database after the pre part and then 20261117300000.
-- SAS1 every materialized pair equals document_current_source();
-- SAS2 the rank bound to the stale pair is retired with exactly one journal entry;
-- SAS3 the consistent control keeps its rank and gets no journal entry;
-- SAS4 source history (artifacts) is unchanged.
\set ON_ERROR_STOP 1
BEGIN;
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sau_source_fixture WHERE k = p $$;
DO $$
DECLARE v record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.documents d
      CROSS JOIN LATERAL extraction_authority_private.document_current_source(d.organization_id, d.id) c
     WHERE d.project_id = pg_temp.id('project')
       AND (d.current_source_artifact_id IS DISTINCT FROM c.source_artifact_id OR d.current_source_sha256 IS DISTINCT FROM c.source_sha256)) THEN
    RAISE EXCEPTION 'SAS1 a materialized pair still disagrees with the resolver';
  END IF;
  IF (SELECT current_source_artifact_id FROM public.documents WHERE id = pg_temp.id('drift')) <> pg_temp.id('drift-newer') THEN
    RAISE EXCEPTION 'SAS1 drift document not on its latest artifact';
  END IF;
  RAISE NOTICE 'SAS1_MATERIALIZED_PAIRS_EQUAL_RESOLVER=PASS';

  SELECT * INTO v FROM public.documents WHERE id = pg_temp.id('drift_ranked');
  IF v.current_source_artifact_id <> pg_temp.id('ranked-newer') OR v.precedence_rank IS NOT NULL
     OR v.operator_override_precedence OR v.precedence_source_sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'SAS2 stale rank survived: %', row_to_json(v);
  END IF;
  IF (SELECT count(*) FROM public.activity_events WHERE entity_id = pg_temp.id('drift_ranked')
        AND event_type = 'document_precedence_changed' AND new_value->>'origin' = 'upgrade_20261117300000'
        AND new_value->>'reason' = 'source_replaced') <> 1 THEN
    RAISE EXCEPTION 'SAS2 retirement journal missing or duplicated';
  END IF;
  RAISE NOTICE 'SAS2_STALE_RANK_RETIRED_WITH_ONE_JOURNAL=PASS';

  SELECT * INTO v FROM public.documents WHERE id = pg_temp.id('control');
  IF v.precedence_rank IS DISTINCT FROM 2 OR NOT v.operator_override_precedence
     OR v.precedence_source_sha256 IS DISTINCT FROM v.current_source_sha256
     OR EXISTS (SELECT 1 FROM public.activity_events WHERE entity_id = pg_temp.id('control')
                  AND event_type = 'document_precedence_changed') THEN
    RAISE EXCEPTION 'SAS3 control changed: %', row_to_json(v);
  END IF;
  RAISE NOTICE 'SAS3_CONSISTENT_RANK_KEPT_NO_JOURNAL=PASS';

  IF (SELECT count(*) FROM public.extraction_source_artifacts a JOIN public.documents d ON d.id = a.source_document_id
       WHERE d.project_id = pg_temp.id('project')) <> 5 THEN
    RAISE EXCEPTION 'SAS4 source history changed';
  END IF;
  RAISE NOTICE 'SAS4_SOURCE_HISTORY_UNCHANGED=PASS';
END $$;
ROLLBACK;
