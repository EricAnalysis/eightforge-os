-- V1 remaining acceptance gaps: relationship receipts written before
-- 20261117310000, part 2 of 2. Run after the pre part and the migrations
-- through 20261117320100 or later.
-- LR1 every pre-upgrade receipt is intent_format 1, outcome unchanged;
-- LR2 an exact retry in the current route's full-intent shape replays an old
--     normalized-intent receipt when the journal confirms the rest of the intent;
-- LR3 a changed intent (reason) under the same request id is refused;
-- LR4 intent no durable request-bound record establishes is refused as
--     unverifiable, even with omitted optional fields or a same-edge review;
-- LR5 exact older transport with a complete null-field journal and exact
--     300000-era full-intent receipts replay;
-- LR6 retries change nothing (edges, journals, receipts);
-- LR7 a new decision is intent_format 2 and gets no normalized-intent fallback.
\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.lr_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.args(p text) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT args FROM public.lr_fixture WHERE k = p $$;
-- The same request again: the recorded view and reviewed sources, the given relationship object, no journal.
CREATE FUNCTION pg_temp.retry(p_request text, p_relationship jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.apply_document_relationship_decision(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), p_request,
    pg_temp.args(p_request)->>'action', p_relationship, pg_temp.args(p_request)->'documents',
    ARRAY(SELECT jsonb_array_elements_text(pg_temp.args(p_request)->'relationships')::uuid),
    pg_temp.args(p_request)->'reviewed', '[]'::jsonb) $$;
CREATE FUNCTION pg_temp.refused(p_request text, p_relationship jsonb, p_message text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.retry(p_request, p_relationship);
  RETURN false;
EXCEPTION WHEN SQLSTATE '55000' THEN
  IF SQLERRM NOT LIKE '%' || p_message || '%' THEN RAISE EXCEPTION 'expected "%" got "%"', p_message, SQLERRM; END IF;
  RETURN true;
END $$;
CREATE FUNCTION pg_temp.counts() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT format('edges=%s journals=%s receipts=%s',
    (SELECT count(*) FROM public.document_relationships WHERE project_id = pg_temp.id('project')),
    (SELECT count(*) FROM public.activity_events WHERE project_id = pg_temp.id('project')
       AND event_type IN ('document_relationship_created', 'document_relationship_changed')),
    (SELECT count(*) FROM public.authority_decision_receipts WHERE organization_id = pg_temp.id('org'))) $$;

DO $$
DECLARE
  v jsonb;
  v_before text := pg_temp.counts();
  v_full jsonb := pg_temp.args('old-link')->'relationship'
    || jsonb_build_object('reason', 'Connect amendment', 'evidence_reference', 'Clause 2', 'forgewing_proposal_id', NULL);
BEGIN
  IF EXISTS (SELECT 1 FROM public.authority_decision_receipts WHERE organization_id = pg_temp.id('org') AND intent_format <> 1) THEN
    RAISE EXCEPTION 'LR1 a pre-upgrade receipt is not intent_format 1';
  END IF;
  RAISE NOTICE 'LR1_PRE_UPGRADE_RECEIPTS_ARE_INTENT_FORMAT_1=PASS';

  v := pg_temp.retry('old-link', v_full);
  IF NOT (v->>'replayed')::boolean OR NOT coalesce((v->>'legacy_receipt')::boolean, false)
     OR v->>'relationship_id' IS DISTINCT FROM pg_temp.args('old-link')->'result'->>'relationship_id' THEN
    RAISE EXCEPTION 'LR2 old link: %', v;
  END IF;
  v := pg_temp.retry('old-unlink', pg_temp.args('old-unlink')->'relationship'
    || jsonb_build_object('reason', 'Remove obsolete attachment', 'evidence_reference', NULL));
  IF NOT (v->>'replayed')::boolean OR NOT coalesce((v->>'legacy_receipt')::boolean, false) THEN RAISE EXCEPTION 'LR2 old unlink: %', v; END IF;
  RAISE NOTICE 'LR2_EXACT_FULL_INTENT_RETRY_REPLAYS_OLD_RECEIPT_JOURNAL_VERIFIED=PASS';

  IF NOT pg_temp.refused('old-link', v_full || jsonb_build_object('reason', 'A different reason'), 'request identity changed')
     OR NOT pg_temp.refused('old-link', v_full || jsonb_build_object('evidence_reference', 'Clause 9'), 'request identity changed')
     OR NOT pg_temp.refused('old-unlink', pg_temp.args('old-unlink')->'relationship'
          || jsonb_build_object('reason', 'Another reason', 'evidence_reference', NULL), 'request identity changed')
     OR NOT pg_temp.refused('old-link', jsonb_build_object('source_document_id', pg_temp.id('base'),
          'target_document_id', pg_temp.id('amendment'), 'relationship_type', 'amends'), 'request identity changed') THEN
    RAISE EXCEPTION 'LR3 a changed intent replayed';
  END IF;
  RAISE NOTICE 'LR3_CHANGED_INTENT_REFUSED=PASS';

  IF NOT pg_temp.refused('old-unchanged', pg_temp.args('old-unchanged')->'relationship'
          || jsonb_build_object('reason', 'Keep filed link', 'evidence_reference', 'Signed exhibit B'), 'intent unverifiable')
     OR NOT pg_temp.refused('old-unchanged', pg_temp.args('old-unchanged')->'relationship'
          || jsonb_build_object('reason', NULL, 'evidence_reference', NULL, 'forgewing_proposal_id', NULL), 'intent unverifiable')
     OR NOT pg_temp.refused('old-unchanged', pg_temp.args('old-unchanged')->'relationship', 'intent unverifiable')
     OR NOT pg_temp.refused('old-incomplete-journal', pg_temp.args('old-incomplete-journal')->'relationship'
          || jsonb_build_object('reason', 'Incomplete historical journal', 'evidence_reference', NULL), 'intent unverifiable')
     OR NOT pg_temp.refused('old-link', v_full || jsonb_build_object('additional_legacy_intent', 'not recorded'),
          'intent unverifiable')
     OR NOT pg_temp.refused('old-link', v_full || jsonb_build_object('forgewing_proposal_id', gen_random_uuid()::text),
          'intent unverifiable')
     OR NOT pg_temp.refused('old-link', v_full || jsonb_build_object('forgewing_proposal_id', pg_temp.id('later-proposal')),
          'intent unverifiable')
     OR NOT pg_temp.refused('old-proposal-ambiguous', pg_temp.args('old-proposal-ambiguous')->'relationship'
          || jsonb_build_object('reason', NULL, 'evidence_reference', NULL, 'forgewing_proposal_id', NULL), 'intent unverifiable')
     OR NOT pg_temp.refused('old-proposal-ambiguous', pg_temp.args('old-proposal-ambiguous')->'relationship'
          || jsonb_build_object('reason', NULL, 'evidence_reference', NULL, 'forgewing_proposal_id', pg_temp.id('earlier-proposal')), 'intent unverifiable') THEN
    RAISE EXCEPTION 'LR4 unverifiable intent replayed';
  END IF;
  RAISE NOTICE 'LR4_UNVERIFIABLE_LEGACY_INTENT_REFUSED_FOR_ADJUDICATION=PASS';

  v := pg_temp.retry('old-attach', pg_temp.args('old-attach')->'relationship');
  IF NOT (v->>'replayed')::boolean OR NOT (v->>'legacy_receipt')::boolean THEN RAISE EXCEPTION 'LR5 original shape: %', v; END IF;
  v := pg_temp.retry('ext-link', pg_temp.args('ext-link')->'relationship');
  IF NOT (v->>'replayed')::boolean OR v ? 'legacy_receipt' THEN RAISE EXCEPTION 'LR5 300000-era receipt: %', v; END IF;
  IF NOT pg_temp.refused('ext-link', pg_temp.args('ext-link')->'relationship' || jsonb_build_object('reason', 'Other'),
       'request identity changed') THEN
    RAISE EXCEPTION 'LR5 300000-era changed intent replayed';
  END IF;
  RAISE NOTICE 'LR5_ORIGINAL_SHAPE_AND_FULL_INTENT_RECEIPTS_REPLAY=PASS';

  IF pg_temp.counts() IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'LR6 retries changed state: % -> %', v_before, pg_temp.counts();
  END IF;
  RAISE NOTICE 'LR6_RETRIES_CHANGE_NOTHING=PASS %', v_before;
END $$;

-- LR7 a decision after the upgrade.
DO $$
DECLARE v jsonb; v_documents jsonb; v_relationships uuid[]; v_reviewed jsonb; v_rel jsonb; v_events jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'authority_status', d.authority_status,
      'operator_override_precedence', coalesce(d.operator_override_precedence, false), 'precedence_rank', d.precedence_rank,
      'document_subtype', d.document_subtype)), '[]') INTO v_documents
    FROM public.documents d WHERE d.project_id = pg_temp.id('project');
  SELECT coalesce(array_agg(r.id ORDER BY r.id), '{}') INTO v_relationships
    FROM public.document_relationships r WHERE r.project_id = pg_temp.id('project');
  v_reviewed := jsonb_build_object(pg_temp.id('amendment'), repeat('a', 64), pg_temp.id('base'), repeat('b', 64),
    pg_temp.id('schedule'), repeat('c', 64));
  v_rel := jsonb_build_object('source_document_id', pg_temp.id('schedule'), 'target_document_id', pg_temp.id('amendment'),
    'relationship_type', 'attached_to', 'reason', 'After upgrade', 'evidence_reference', NULL, 'forgewing_proposal_id', NULL);
  v_events := jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('schedule'),
    'event_type', 'document_relationship_created', 'old_value', NULL, 'new_value', jsonb_build_object('reason', 'After upgrade')));
  v := public.apply_document_relationship_decision(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), 'new-link',
    'link', v_rel, v_documents, v_relationships, v_reviewed, v_events);
  IF NOT (v->>'changed')::boolean OR (SELECT intent_format FROM public.authority_decision_receipts
       WHERE organization_id = pg_temp.id('org') AND request_id = 'new-link') <> 2 THEN
    RAISE EXCEPTION 'LR7 new receipt: %', v;
  END IF;
  v := public.apply_document_relationship_decision(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), 'new-link',
    'link', v_rel, v_documents, v_relationships, v_reviewed, '[]'::jsonb);
  IF NOT (v->>'replayed')::boolean THEN RAISE EXCEPTION 'LR7 exact retry: %', v; END IF;
  BEGIN
    PERFORM public.apply_document_relationship_decision(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), 'new-link',
      'link', jsonb_build_object('source_document_id', v_rel->'source_document_id', 'target_document_id', v_rel->'target_document_id',
        'relationship_type', v_rel->'relationship_type'), v_documents, v_relationships, v_reviewed, '[]'::jsonb);
    RAISE EXCEPTION 'LR7 a format-2 receipt accepted the normalized-intent fallback';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  RAISE NOTICE 'LR7_NEW_RECEIPTS_FORMAT_2_NO_FALLBACK=PASS';
END $$;
