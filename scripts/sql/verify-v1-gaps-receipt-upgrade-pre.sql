-- V1 remaining acceptance gaps: relationship receipts written before
-- 20261117310000, part 1 of 2. DISPOSABLE databases only. Run on a database
-- migrated through 20261117290000 or 20261117300000 (before 20261117310000):
--   python scripts/verify-v1-sql-disposable.py upgrade 20261117290000 \
--     verify-v1-gaps-receipt-upgrade-pre.sql verify-v1-gaps-receipt-upgrade-post.sql
--   python scripts/verify-v1-sql-disposable.py upgrade 20261117300000 \
--     verify-v1-gaps-receipt-upgrade-pre.sql verify-v1-gaps-receipt-upgrade-post.sql
-- Records legitimate receipts through the pre-upgrade RPC in both transport
-- shapes it received: the 280000-era route's normalized relationship, and the
-- 300000-era route's full intent. Commits (part 2 reads it).
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'authority_decision_receipts' AND column_name = 'intent_format') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117310000';
  END IF;
END $$;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE TABLE public.lr_fixture (k text PRIMARY KEY, id uuid, args jsonb);
INSERT INTO public.lr_fixture(k, id) VALUES ('org', gen_random_uuid()), ('project', gen_random_uuid()), ('actor', gen_random_uuid()),
  ('amendment', gen_random_uuid()), ('base', gen_random_uuid()), ('schedule', gen_random_uuid()), ('other-amendment', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.lr_fixture WHERE k = p $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'legacy receipt org');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'legacy receipt project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
  SELECT pg_temp.id(k), pg_temp.id('org'), pg_temp.id('project'), k, 'lr/' || k, CASE k WHEN 'schedule' THEN 'rate_sheet' ELSE 'contract' END
    FROM unnest(ARRAY['amendment', 'base', 'schedule', 'other-amendment']) k;
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256, storage_object_version,
    media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
  SELECT gen_random_uuid(), pg_temp.id('org'), pg_temp.id(k), repeat(c, 64), 'v1', 'application/pdf', 1, 'documents', 'lr/' || k,
    clock_timestamp()
    FROM (VALUES ('amendment', 'a'), ('base', 'b'), ('schedule', 'c'), ('other-amendment', 'd')) v(k, c);

-- The view and reviewed sources the route sent, recorded with each request so
-- part 2 retries byte-for-byte.
CREATE FUNCTION pg_temp.decide(p_request text, p_action text, p_relationship jsonb, p_events jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE v_documents jsonb; v_relationships uuid[]; v_reviewed jsonb; v_result jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'authority_status', d.authority_status,
      'operator_override_precedence', coalesce(d.operator_override_precedence, false), 'precedence_rank', d.precedence_rank,
      'document_subtype', d.document_subtype)), '[]') INTO v_documents
    FROM public.documents d WHERE d.project_id = pg_temp.id('project');
  SELECT coalesce(array_agg(r.id ORDER BY r.id), '{}') INTO v_relationships
    FROM public.document_relationships r WHERE r.project_id = pg_temp.id('project');
  v_reviewed := jsonb_build_object(pg_temp.id('amendment'), repeat('a', 64), pg_temp.id('base'), repeat('b', 64),
    pg_temp.id('schedule'), repeat('c', 64), pg_temp.id('other-amendment'), repeat('d', 64));
  v_result := public.apply_document_relationship_decision(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
    p_request, p_action, p_relationship, v_documents, v_relationships, v_reviewed, p_events);
  INSERT INTO public.lr_fixture(k, id, args) VALUES (p_request, (v_result->>'relationship_id')::uuid,
    jsonb_build_object('action', p_action, 'relationship', p_relationship, 'documents', v_documents,
      'relationships', to_jsonb(v_relationships), 'reviewed', v_reviewed, 'result', v_result));
  RETURN v_result;
END $$;

CREATE FUNCTION pg_temp.record_proposal(p_source text, p_digest text) RETURNS uuid LANGUAGE sql AS $$
  SELECT proposal_id FROM public.record_forgewing_relationship_proposal(
    pg_temp.id('org'), pg_temp.id('project'), pg_temp.id(p_source), pg_temp.id('base'), 'amends',
    'referenced_amendment_link', 'deterministic_b7_candidate', NULL, NULL, NULL, 1,
    jsonb_build_array(jsonb_build_object('documentId', pg_temp.id(p_source), 'page', 1, 'matchedText', 'This amends the agreement.')),
    'The amendment names the original agreement', repeat('a', 64), p_digest, pg_temp.id('actor'))
$$;

DO $$
DECLARE v jsonb; v_attach uuid; v_original_link uuid; v_later_proposal uuid; v_earlier_proposal uuid;
BEGIN
  -- 280000-era route: the normalized relationship only.
  v := pg_temp.decide('old-link', 'link', jsonb_build_object('source_document_id', pg_temp.id('amendment'),
      'target_document_id', pg_temp.id('base'), 'relationship_type', 'amends'),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('amendment'),
      'event_type', 'document_relationship_created', 'old_value', NULL,
      'new_value', jsonb_build_object('reason', 'Connect amendment', 'evidence_reference', 'Clause 2'))));
  IF NOT (v->>'changed')::boolean THEN RAISE EXCEPTION 'old-link did not commit'; END IF;
  v_original_link := (v->>'relationship_id')::uuid;
  -- A legitimate later review of the edge is not evidence of which proposal
  -- was supplied to the earlier link action.
  v_later_proposal := pg_temp.record_proposal('amendment', repeat('b', 64));
  PERFORM public.record_forgewing_relationship_proposal_review(pg_temp.id('org'), v_later_proposal,
    'already_linked', v_original_link, 'Independently reviewed after the link', pg_temp.id('actor'), repeat('1', 64));
  INSERT INTO public.lr_fixture(k, id) VALUES ('later-proposal', v_later_proposal);
  v := pg_temp.decide('old-attach', 'link', jsonb_build_object('source_document_id', pg_temp.id('schedule'),
      'target_document_id', pg_temp.id('base'), 'relationship_type', 'attached_to'),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('schedule'),
      'event_type', 'document_relationship_created', 'old_value', NULL,
      'new_value', jsonb_build_object('reason', NULL, 'evidence_reference', NULL))));
  v_attach := (v->>'relationship_id')::uuid;
  v := pg_temp.decide('old-unlink', 'unlink', jsonb_build_object('id', v_attach),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('schedule'),
      'event_type', 'document_relationship_changed', 'old_value', jsonb_build_object('relationship_id', v_attach),
      'new_value', jsonb_build_object('action', 'removed', 'reason', 'Remove obsolete attachment', 'evidence_reference', NULL))));
  -- An identical existing edge never journaled the submitted optional intent.
  v := pg_temp.decide('old-unchanged', 'link', jsonb_build_object('source_document_id', pg_temp.id('amendment'),
      'target_document_id', pg_temp.id('base'), 'relationship_type', 'amends'),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('amendment'),
      'event_type', 'document_relationship_created', 'new_value',
      jsonb_build_object('reason', 'Keep filed link', 'evidence_reference', 'Signed exhibit B'))));
  IF (v->>'changed')::boolean THEN RAISE EXCEPTION 'old-unchanged changed'; END IF;
  -- An eligible proposal existed when this receipt was committed. Neither its
  -- presence nor a final review would establish the request's optional intent.
  v_earlier_proposal := pg_temp.record_proposal('other-amendment', repeat('c', 64));
  v := pg_temp.decide('old-proposal-ambiguous', 'link', jsonb_build_object('source_document_id', pg_temp.id('other-amendment'),
      'target_document_id', pg_temp.id('base'), 'relationship_type', 'amends'),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('other-amendment'),
      'event_type', 'document_relationship_created', 'new_value', jsonb_build_object('reason', NULL, 'evidence_reference', NULL))));
  IF v->>'changed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'old-proposal-ambiguous did not commit'; END IF;
  PERFORM public.record_forgewing_relationship_proposal_review(pg_temp.id('org'), v_earlier_proposal,
    'accepted', (v->>'relationship_id')::uuid, NULL, pg_temp.id('actor'), repeat('2', 64));
  INSERT INTO public.lr_fixture(k, id) VALUES ('earlier-proposal', v_earlier_proposal);
  -- 300000-era route: the full intent in the relationship object.
  v := pg_temp.decide('ext-link', 'link', jsonb_build_object('source_document_id', pg_temp.id('schedule'),
      'target_document_id', pg_temp.id('base'), 'relationship_type', 'attached_to', 'reason', 'Attach schedule',
      'evidence_reference', NULL, 'forgewing_proposal_id', NULL),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('schedule'),
      'event_type', 'document_relationship_created', 'old_value', NULL,
      'new_value', jsonb_build_object('reason', 'Attach schedule', 'evidence_reference', NULL))));
  v_attach := (v->>'relationship_id')::uuid;
  PERFORM pg_temp.decide('old-incomplete-journal', 'unlink', jsonb_build_object('id', v_attach),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('schedule'),
      'event_type', 'document_relationship_changed', 'old_value', jsonb_build_object('relationship_id', v_attach),
      'new_value', jsonb_build_object('action', 'removed', 'reason', 'Incomplete historical journal'))));
  IF (SELECT count(*) FROM public.authority_decision_receipts WHERE organization_id = pg_temp.id('org')) <> 7 THEN
    RAISE EXCEPTION 'LR pre: expected seven receipts';
  END IF;
  RAISE NOTICE 'LR0_PRE_UPGRADE_RECEIPTS_RECORDED=PASS (7 receipts, both transport shapes)';
END $$;
