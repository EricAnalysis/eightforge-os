-- V1 authority closure, precedence source-binding upgrade control, part 2 of 2.
-- DISPOSABLE databases only. Run after 20261117270000 on the pre-state.
\set ON_ERROR_STOP 1
DO $$
DECLARE v record; v_events jsonb;
BEGIN
  -- PBU1 a rank whose whole source history is one identity is bound to it and kept.
  SELECT d.* INTO v FROM public.documents d JOIN public.pbu_fixture f ON f.id = d.id WHERE f.k = 'single';
  IF v.precedence_source_sha256 IS DISTINCT FROM repeat('a', 64) OR NOT v.operator_override_precedence OR v.precedence_rank <> 1 THEN
    RAISE EXCEPTION 'PBU1 single %', row_to_json(v); END IF;
  SELECT d.* INTO v FROM public.documents d JOIN public.pbu_fixture f ON f.id = d.id WHERE f.k = 'reuploaded';
  IF v.precedence_source_sha256 IS DISTINCT FROM repeat('b', 64) OR v.precedence_rank <> 2 THEN
    RAISE EXCEPTION 'PBU1 identical re-upload %', row_to_json(v); END IF;
  RAISE NOTICE 'PBU1_UNCHANGED_SOURCE_HISTORY_RANKS_BOUND=PASS';
  -- PBU2 a rank over a changed source history is retired, its previous values journaled.
  SELECT d.* INTO v FROM public.documents d JOIN public.pbu_fixture f ON f.id = d.id WHERE f.k = 'replaced';
  SELECT jsonb_agg(jsonb_build_object('old', e.old_value, 'new', e.new_value)) INTO v_events
    FROM public.activity_events e WHERE e.entity_id = v.id AND e.event_type = 'document_precedence_changed';
  IF v.operator_override_precedence OR v.precedence_rank IS NOT NULL OR v.precedence_source_sha256 IS NOT NULL
     OR jsonb_array_length(v_events) <> 1
     OR v_events->0->'old' <> jsonb_build_object('operator_override_precedence', true, 'precedence_rank', 1, 'precedence_source_sha256', NULL)
     OR v_events->0->'new'->>'reason' <> 'source_history_unverifiable' OR v_events->0->'new'->>'current_source_sha256' <> repeat('d', 64) THEN
    RAISE EXCEPTION 'PBU2 % %', row_to_json(v), v_events; END IF;
  RAISE NOTICE 'PBU2_CHANGED_SOURCE_RANK_RETIRED_HISTORY_JOURNALED=PASS';
  -- PBU3 a rank on a document without any source keeps its effect, unbound (no source to change).
  SELECT d.* INTO v FROM public.documents d JOIN public.pbu_fixture f ON f.id = d.id WHERE f.k = 'unsourced';
  IF v.precedence_rank <> 2 OR v.precedence_source_sha256 IS NOT NULL THEN RAISE EXCEPTION 'PBU3 %', row_to_json(v); END IF;
  RAISE NOTICE 'PBU3_UNSOURCED_RANK_KEPT_UNBOUND=PASS';
  -- PBU4 unranked documents are untouched; only the one stale rank produced a journal entry.
  SELECT d.* INTO v FROM public.documents d JOIN public.pbu_fixture f ON f.id = d.id WHERE f.k = 'unranked';
  IF v.precedence_rank IS NOT NULL OR coalesce(v.operator_override_precedence, false) OR v.precedence_source_sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'PBU4 %', row_to_json(v); END IF;
  IF (SELECT count(*) FROM public.activity_events e JOIN public.pbu_fixture f ON f.id = e.entity_id
       WHERE e.event_type = 'document_precedence_changed') <> 1 THEN RAISE EXCEPTION 'PBU4 journal'; END IF;
  RAISE NOTICE 'PBU4_UNRANKED_UNTOUCHED_ONE_RETIREMENT=PASS';
  -- PBU5 after the upgrade, the unsourced rank's first source is a source change and retires it.
  INSERT INTO public.extraction_source_artifacts(organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    SELECT (SELECT id FROM public.pbu_fixture WHERE k = 'org'), f.id, repeat('9', 64), 'v1', 'application/pdf', 1, 'documents', 'pbu/unsourced'
      FROM public.pbu_fixture f WHERE f.k = 'unsourced';
  SELECT d.* INTO v FROM public.documents d JOIN public.pbu_fixture f ON f.id = d.id WHERE f.k = 'unsourced';
  IF v.precedence_rank IS NOT NULL THEN RAISE EXCEPTION 'PBU5 %', row_to_json(v); END IF;
  RAISE NOTICE 'PBU5_FIRST_SOURCE_RETIRES_UNSOURCED_RANK=PASS';
END $$;
