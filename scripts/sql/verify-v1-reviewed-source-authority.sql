-- V1 final closure: reviewed-source intent, decision revision and receipts,
-- atomic relationship decisions, current-source identity
-- (20261117280000_v1_reviewed_source_authority). DISPOSABLE databases only;
-- rolls back. Each case asserts persisted state and the journal.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable reviewed source test';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
CREATE TEMP TABLE rs_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO rs_ids VALUES ('org', gen_random_uuid()), ('org2', gen_random_uuid()), ('project', gen_random_uuid()),
  ('project2', gen_random_uuid()), ('foreign_project', gen_random_uuid()), ('actor', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM rs_ids WHERE k = p_k $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'reviewed source org'), (pg_temp.id('org2'), 'other tenant');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'reviewed source project'),
  (pg_temp.id('project2'), pg_temp.id('org'), 'second project'), (pg_temp.id('foreign_project'), pg_temp.id('org2'), 'foreign');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');

-- A contract with a verified A1 publication over p_sha, in p_project.
CREATE FUNCTION pg_temp.doc(p_k text, p_sha text, p_project text DEFAULT 'project', p_status text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_org uuid;
BEGIN
  v_org := (SELECT organization_id FROM public.projects WHERE id = pg_temp.id(p_project));
  INSERT INTO rs_ids VALUES (p_k, v_doc);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type, authority_status)
    VALUES (v_doc, v_org, pg_temp.id(p_project), p_k, 'rs/' || p_k, 'contract', p_status);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (v_art, v_org, v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'rs/' || p_k, clock_timestamp());
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, v_org, 'insert',
    '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[],"structured_fields":{}}}}'::jsonb, NULL, NULL);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, p_sha, 'v1', 'rs:' || p_k, 'ci');
  RETURN v_doc;
END $$;
CREATE FUNCTION pg_temp.add_artifact(p_k text, p_sha text, p_version text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_art uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    SELECT v_art, d.organization_id, d.id, p_sha, p_version, 'application/pdf', 2, 'documents', 'rs/' || p_k, clock_timestamp()
      FROM public.documents d WHERE d.id = pg_temp.id(p_k);
  RETURN v_art;
END $$;
CREATE FUNCTION pg_temp.republish(p_k text, p_sha text, p_version text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_art uuid; v_r record;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = pg_temp.id(p_k);
  v_art := pg_temp.add_artifact(p_k, p_sha, p_version);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id(p_k), pg_temp.id('org'), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics,republished}', to_jsonb(p_version)), v_target.id, v_target.data);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id,
    (SELECT authority_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id(p_k)),
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = pg_temp.id(p_k) AND e.field_key IS NULL),
    v_target.id, v_art, p_sha, p_version, 'rs:' || p_k || ':' || p_version, 'republication');
END $$;
CREATE FUNCTION pg_temp.correct(p_k text, p_value jsonb, p_request text, p_expected uuid[], p_reviewed text) RETURNS record
LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.apply_document_fact_correction(pg_temp.id('org'), pg_temp.id(p_k), pg_temp.id('actor'),
    gen_random_uuid(), p_request, 'nte_amount', ARRAY['nte_amount'], p_value, NULL, 'correct', 'qa', false, p_expected,
    NULL, '{"source":"qa"}'::jsonb, p_reviewed);
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.expect_error(p_sql text, p_state text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN others THEN
  IF SQLSTATE <> p_state THEN RAISE EXCEPTION 'expected % got % (%)', p_state, SQLSTATE, SQLERRM; END IF;
  RETURN true;
END $$;
-- The caller's complete view of the project (what the route sends).
CREATE FUNCTION pg_temp.view_documents(p_project text DEFAULT 'project') RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'authority_status', d.authority_status,
    'operator_override_precedence', coalesce(d.operator_override_precedence, false), 'precedence_rank', d.precedence_rank,
    'document_subtype', d.document_subtype)), '[]') FROM public.documents d WHERE d.project_id = pg_temp.id(p_project) $$;
CREATE FUNCTION pg_temp.view_relationships(p_project text DEFAULT 'project') RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(r.id ORDER BY r.id), '{}') FROM public.document_relationships r WHERE r.project_id = pg_temp.id(p_project) $$;
CREATE FUNCTION pg_temp.rank_sql(p_k text, p_request text, p_reviewed jsonb, p_documents jsonb DEFAULT NULL,
  p_relationships uuid[] DEFAULT NULL) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT format($q$SELECT public.apply_document_precedence_decision(%L, %L, %L, %L, %L::jsonb, '[]'::jsonb, %L::jsonb, %L::jsonb,
    %L::jsonb, %L::uuid[], %L::jsonb)$q$, pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), p_request,
    jsonb_build_object('action', 'set_governing', 'documentId', pg_temp.id(p_k)),
    jsonb_build_array(jsonb_build_object('id', pg_temp.id(p_k), 'operator_override_precedence', true, 'precedence_rank', 1)),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id(p_k), 'event_type',
      'governing_document_changed', 'old_value', NULL, 'new_value', '{}'::jsonb)),
    coalesce(p_documents, pg_temp.view_documents()), coalesce(p_relationships, pg_temp.view_relationships()), p_reviewed) $$;
CREATE FUNCTION pg_temp.link_sql(p_source text, p_target text, p_type text, p_request text, p_reviewed jsonb,
  p_project text DEFAULT 'project') RETURNS text LANGUAGE sql STABLE AS $$
  SELECT format($q$SELECT public.apply_document_relationship_decision(%L, %L, %L, %L, 'link', %L::jsonb, %L::jsonb,
    %L::uuid[], %L::jsonb, %L::jsonb)$q$, pg_temp.id('org'), pg_temp.id(p_project), pg_temp.id('actor'), p_request,
    jsonb_build_object('source_document_id', pg_temp.id(p_source), 'target_document_id', pg_temp.id(p_target),
      'relationship_type', p_type),
    pg_temp.view_documents(p_project), pg_temp.view_relationships(p_project), p_reviewed,
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id(p_source),
      'event_type', 'document_relationship_created', 'old_value', NULL, 'new_value', jsonb_build_object('relationship_type', p_type)))) $$;
CREATE FUNCTION pg_temp.reviewed(VARIADIC p_pairs text[]) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE v jsonb := '{}'; i integer := 1;
BEGIN
  WHILE i < cardinality(p_pairs) LOOP
    v := v || jsonb_build_object(pg_temp.id(p_pairs[i]), p_pairs[i + 1]); i := i + 2;
  END LOOP;
  RETURN v;
END $$;

-- RS1 the document carries its current source, publication-first, maintained by source writes.
DO $$
BEGIN
  PERFORM pg_temp.doc('a', repeat('a', 64));
  IF (SELECT current_source_sha256 FROM public.documents WHERE id = pg_temp.id('a')) IS DISTINCT FROM repeat('a', 64) THEN
    RAISE EXCEPTION 'RS1 initial'; END IF;
  -- A newer unpublished artifact does not change a published document's current source.
  PERFORM pg_temp.add_artifact('a', repeat('f', 64), 'v-pending');
  IF (SELECT current_source_sha256 FROM public.documents WHERE id = pg_temp.id('a')) IS DISTINCT FROM repeat('a', 64) THEN
    RAISE EXCEPTION 'RS1 publication-first'; END IF;
  RAISE NOTICE 'RS1_CURRENT_SOURCE_MAINTAINED_PUBLICATION_FIRST=PASS';
END $$;

-- RS2 corrections: same source accepted; missing / stale / changed refused with nothing written; retry replays.
DO $$
DECLARE v record; v2 record; v_rows integer;
BEGIN
  v := pg_temp.correct('a', '150000', 'rs2-a', '{}', repeat('a', 64));
  IF v.reviewed_source_sha256 <> repeat('a', 64) OR v.replayed THEN RAISE EXCEPTION 'RS2 same source'; END IF;
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L, %L, %L, %L::uuid[], NULL)', 'a', '160000', 'rs2-null',
      ARRAY[v.override_id]), '22023') THEN RAISE EXCEPTION 'RS2 missing reviewed source accepted'; END IF;
  -- Identical-byte re-upload republished: same identity, accepted.
  PERFORM pg_temp.republish('a', repeat('a', 64), 'v2-identical');
  v2 := pg_temp.correct('a', '160000', 'rs2-identical', ARRAY[v.override_id], repeat('a', 64));
  IF v2.reviewed_source_sha256 <> repeat('a', 64) THEN RAISE EXCEPTION 'RS2 identical re-upload'; END IF;
  -- Material replacement between review and submit: refused, nothing written.
  PERFORM pg_temp.republish('a', repeat('b', 64), 'v3-changed');
  SELECT count(*) INTO v_rows FROM public.document_fact_overrides WHERE document_id = pg_temp.id('a');
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L, %L, %L, %L::uuid[], %L)', 'a', '170000', 'rs2-stale',
      ARRAY[v2.override_id], repeat('a', 64)), '55000') THEN RAISE EXCEPTION 'RS2 stale review accepted'; END IF;
  IF (SELECT count(*) FROM public.document_fact_overrides WHERE document_id = pg_temp.id('a')) <> v_rows THEN
    RAISE EXCEPTION 'RS2 partial'; END IF;
  -- A committed request replays even after the source changed (idempotent retry).
  v := pg_temp.correct('a', '160000', 'rs2-identical', ARRAY[v.override_id], repeat('a', 64));
  IF NOT v.replayed OR v.override_id <> v2.override_id THEN RAISE EXCEPTION 'RS2 replay'; END IF;
  -- Reviewed on the replacement: accepted and bound to it.
  v := pg_temp.correct('a', '170000', 'rs2-b', ARRAY[v2.override_id], repeat('b', 64));
  IF v.reviewed_source_sha256 <> repeat('b', 64) THEN RAISE EXCEPTION 'RS2 rebind'; END IF;
  -- The journal records the operator's reviewed source.
  IF NOT EXISTS (SELECT 1 FROM public.activity_events WHERE entity_id = pg_temp.id('a') AND event_type = 'override_applied'
      AND new_value->>'operator_reviewed_source_sha256' = repeat('b', 64)) THEN RAISE EXCEPTION 'RS2 journal'; END IF;
  -- Cross-tenant document: refused.
  PERFORM pg_temp.doc('foreign', repeat('9', 64), 'foreign_project');
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L, %L, %L, %L::uuid[], %L)', 'foreign', '1', 'rs2-x',
      '{}'::uuid[], repeat('9', 64)), '42501') THEN RAISE EXCEPTION 'RS2 cross tenant'; END IF;
  RAISE NOTICE 'RS2_CORRECTION_REVIEWED_SOURCE_ENFORCED_RETRY_IDEMPOTENT=PASS';
END $$;

-- RS3 reviews: the same reviewed-source rule.
DO $$
DECLARE v record;
BEGIN
  PERFORM pg_temp.doc('r', repeat('c', 64));
  SELECT * INTO v FROM public.record_document_fact_review(pg_temp.id('org'), pg_temp.id('r'), pg_temp.id('actor'),
    gen_random_uuid(), 'rs3-1', 'owner_name', 'confirmed', '"City"'::jsonb, NULL, NULL, 'review_recorded', NULL, '{}'::jsonb,
    repeat('c', 64));
  IF v.reviewed_source_sha256 <> repeat('c', 64) THEN RAISE EXCEPTION 'RS3 bind'; END IF;
  PERFORM pg_temp.republish('r', repeat('d', 64), 'v2');
  IF NOT pg_temp.expect_error(format($q$SELECT * FROM public.record_document_fact_review(%L, %L, %L, gen_random_uuid(), 'rs3-2',
      'owner_name', 'confirmed', '"City"'::jsonb, NULL, %L, 'review_recorded', NULL, '{}'::jsonb, %L)$q$,
      pg_temp.id('org'), pg_temp.id('r'), pg_temp.id('actor'), v.review_id, repeat('c', 64)), '55000') THEN
    RAISE EXCEPTION 'RS3 stale review accepted'; END IF;
  IF NOT pg_temp.expect_error(format($q$SELECT * FROM public.record_document_fact_review(%L, %L, %L, gen_random_uuid(), 'rs3-3',
      'owner_name', 'confirmed', '"City"'::jsonb, NULL, %L, 'review_recorded', NULL, '{}'::jsonb, NULL)$q$,
      pg_temp.id('org'), pg_temp.id('r'), pg_temp.id('actor'), v.review_id), '22023') THEN
    RAISE EXCEPTION 'RS3 missing reviewed source accepted'; END IF;
  RAISE NOTICE 'RS3_REVIEW_REVIEWED_SOURCE_ENFORCED=PASS';
END $$;

-- RS4 precedence: reviewed source per ranked document, complete revision, durable receipt.
DO $$
DECLARE v jsonb; v_events integer; v_stale_view jsonb;
BEGIN
  PERFORM pg_temp.doc('p', repeat('1', 64));
  v_stale_view := pg_temp.view_documents();
  v := (SELECT x FROM (SELECT NULL::jsonb x) s);
  EXECUTE pg_temp.rank_sql('p', 'rs4-1', pg_temp.reviewed('p', repeat('1', 64))) INTO v;
  IF (v->>'updated')::int <> 1 OR (v->>'replayed')::boolean
     OR (SELECT precedence_source_sha256 FROM public.documents WHERE id = pg_temp.id('p')) <> repeat('1', 64) THEN
    RAISE EXCEPTION 'RS4 apply %', v; END IF;
  SELECT count(*) INTO v_events FROM public.activity_events WHERE project_id = pg_temp.id('project') AND event_type = 'governing_document_changed';
  -- Same request replays its receipt; nothing is applied twice.
  EXECUTE format($q$SELECT public.apply_document_precedence_decision(%L, %L, %L, 'rs4-1', %L::jsonb, '[]'::jsonb, %L::jsonb, %L::jsonb,
    %L::jsonb, %L::uuid[], %L::jsonb)$q$, pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
    jsonb_build_object('action', 'set_governing', 'documentId', pg_temp.id('p')),
    jsonb_build_array(jsonb_build_object('id', pg_temp.id('p'), 'operator_override_precedence', true, 'precedence_rank', 1)),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('p'), 'event_type',
      'governing_document_changed', 'old_value', NULL, 'new_value', '{}'::jsonb)),
    v_stale_view, '{}'::uuid[], pg_temp.reviewed('p', repeat('1', 64))) INTO v;
  IF NOT (v->>'replayed')::boolean OR (SELECT count(*) FROM public.activity_events WHERE project_id = pg_temp.id('project')
      AND event_type = 'governing_document_changed') <> v_events THEN RAISE EXCEPTION 'RS4 replay %', v; END IF;
  -- A changed intent under the same request id is refused.
  IF NOT pg_temp.expect_error(pg_temp.rank_sql('a', 'rs4-1', pg_temp.reviewed('a', repeat('b', 64))), '55000') THEN
    RAISE EXCEPTION 'RS4 changed intent accepted'; END IF;
  -- A stale view (a peer changed since it was read) is refused.
  IF NOT pg_temp.expect_error(pg_temp.rank_sql('a', 'rs4-stale-view', pg_temp.reviewed('a', repeat('b', 64)), v_stale_view), '55000') THEN
    RAISE EXCEPTION 'RS4 stale peer view accepted'; END IF;
  -- Missing and stale reviewed sources are refused.
  IF NOT pg_temp.expect_error(pg_temp.rank_sql('a', 'rs4-missing', '{}'::jsonb), '22023') THEN RAISE EXCEPTION 'RS4 missing'; END IF;
  IF NOT pg_temp.expect_error(pg_temp.rank_sql('a', 'rs4-stale-src', pg_temp.reviewed('a', repeat('a', 64))), '55000') THEN
    RAISE EXCEPTION 'RS4 stale source'; END IF;
  -- A reviewed source naming a document outside the project is refused.
  PERFORM pg_temp.doc('other_project_doc', repeat('2', 64), 'project2');
  IF NOT pg_temp.expect_error(pg_temp.rank_sql('a', 'rs4-xproject',
      pg_temp.reviewed('a', repeat('b', 64), 'other_project_doc', repeat('2', 64))), '42501') THEN
    RAISE EXCEPTION 'RS4 cross project'; END IF;
  -- The journal carries the request id and the reviewed sources.
  IF NOT EXISTS (SELECT 1 FROM public.activity_events WHERE entity_id = pg_temp.id('p') AND event_type = 'governing_document_changed'
      AND new_value->>'request_id' = 'rs4-1' AND new_value->'operator_reviewed_sources'->>pg_temp.id('p')::text = repeat('1', 64)) THEN
    RAISE EXCEPTION 'RS4 journal'; END IF;
  RAISE NOTICE 'RS4_PRECEDENCE_REVIEWED_SOURCE_REVISION_RECEIPT=PASS';
END $$;

-- RS5 relationships: link and unlink are atomic with their journal; same rules.
CREATE FUNCTION pg_temp.fail_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'injected journal failure' USING ERRCODE = '58000'; END $$;
DO $$
DECLARE v jsonb; v_rel uuid; v_events integer; v_docs jsonb; v_rels uuid[]; v_call text;
BEGIN
  PERFORM pg_temp.doc('base', repeat('3', 64));
  PERFORM pg_temp.doc('amend', repeat('4', 64));
  PERFORM pg_temp.doc('ref', repeat('5', 64), 'project', 'reference_only');
  PERFORM pg_temp.doc('sup', repeat('6', 64), 'project', 'superseded');
  PERFORM pg_temp.doc('arch', repeat('7', 64), 'project', 'archived');
  -- Link: one edge and its journal entry, in one call. The exact payload is
  -- kept so the retry below resends it unchanged (the view read before the link).
  v_docs := pg_temp.view_documents(); v_rels := pg_temp.view_relationships();
  v_call := format($q$SELECT public.apply_document_relationship_decision(%L, %L, %L, 'rs5-link', 'link', %L::jsonb, %L::jsonb,
    %L::uuid[], %L::jsonb, %L::jsonb)$q$, pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
    jsonb_build_object('source_document_id', pg_temp.id('amend'), 'target_document_id', pg_temp.id('base'), 'relationship_type', 'amends'),
    v_docs, v_rels, pg_temp.reviewed('amend', repeat('4', 64), 'base', repeat('3', 64)),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('amend'),
      'event_type', 'document_relationship_created', 'old_value', NULL, 'new_value', '{"relationship_type":"amends"}'::jsonb)));
  EXECUTE v_call INTO v;
  v_rel := (v->>'relationship_id')::uuid;
  IF NOT (v->>'changed')::boolean OR NOT EXISTS (SELECT 1 FROM public.document_relationships WHERE id = v_rel)
     OR NOT EXISTS (SELECT 1 FROM public.activity_events WHERE event_type = 'document_relationship_created'
       AND new_value->>'relationship_id' = v_rel::text AND new_value->>'request_id' = 'rs5-link') THEN
    RAISE EXCEPTION 'RS5 link %', v; END IF;
  -- Duplicate request (lost response, retried): replays the receipt; no second edge or event.
  SELECT count(*) INTO v_events FROM public.activity_events WHERE event_type = 'document_relationship_created';
  EXECUTE v_call INTO v;
  IF NOT (v->>'replayed')::boolean OR (v->>'relationship_id')::uuid <> v_rel
     OR (SELECT count(*) FROM public.activity_events WHERE event_type = 'document_relationship_created') <> v_events THEN
    RAISE EXCEPTION 'RS5 duplicate request %', v; END IF;
  -- A different intent under the same request id is refused.
  IF position('"relationship_type": "amends"' IN v_call) = 0 THEN RAISE EXCEPTION 'RS5 probe would not change the intent'; END IF;
  IF NOT pg_temp.expect_error(replace(v_call, '"relationship_type": "amends"', '"relationship_type": "attached_to"'), '55000') THEN
    RAISE EXCEPTION 'RS5 changed intent accepted'; END IF;
  RAISE NOTICE 'RS5a_LINK_ATOMIC_DUPLICATE_REQUEST_REPLAYS_CHANGED_INTENT_REFUSED=PASS';
END $$;
DO $$
DECLARE v jsonb; v_rel uuid; v_events integer; v_rels integer;
BEGIN
  v_rel := (SELECT id FROM public.document_relationships WHERE source_document_id = pg_temp.id('amend') AND relationship_type = 'amends');
  -- An identical link with a new request id is unchanged: no second edge, no journal.
  SELECT count(*) INTO v_events FROM public.activity_events WHERE event_type = 'document_relationship_created';
  EXECUTE pg_temp.link_sql('amend', 'base', 'amends', 'rs5-again', pg_temp.reviewed('amend', repeat('4', 64), 'base', repeat('3', 64))) INTO v;
  IF (v->>'changed')::boolean OR (v->>'relationship_id')::uuid <> v_rel
     OR (SELECT count(*) FROM public.activity_events WHERE event_type = 'document_relationship_created') <> v_events THEN
    RAISE EXCEPTION 'RS5 existing edge %', v; END IF;
  -- Audit failure: the edge is not created.
  SELECT count(*) INTO v_rels FROM public.document_relationships WHERE project_id = pg_temp.id('project');
  CREATE TRIGGER rs_fail_journal BEFORE INSERT ON public.activity_events FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_journal();
  IF NOT pg_temp.expect_error(pg_temp.link_sql('ref', 'base', 'attached_to', 'rs5-auditfail',
      pg_temp.reviewed('ref', repeat('5', 64), 'base', repeat('3', 64))), '58000') THEN RAISE EXCEPTION 'RS5 audit failure accepted'; END IF;
  DROP TRIGGER rs_fail_journal ON public.activity_events;
  IF (SELECT count(*) FROM public.document_relationships WHERE project_id = pg_temp.id('project')) <> v_rels
     OR EXISTS (SELECT 1 FROM public.authority_decision_receipts WHERE request_id = 'rs5-auditfail') THEN
    RAISE EXCEPTION 'RS5 audit failure left state'; END IF;
  -- Reference-only, superseded and archived documents may be linked as evidence (journaled); governing is the shared eligibility rule.
  EXECUTE pg_temp.link_sql('ref', 'base', 'attached_to', 'rs5-ref', pg_temp.reviewed('ref', repeat('5', 64), 'base', repeat('3', 64))) INTO v;
  EXECUTE pg_temp.link_sql('sup', 'base', 'amends', 'rs5-sup', pg_temp.reviewed('sup', repeat('6', 64), 'base', repeat('3', 64))) INTO v;
  EXECUTE pg_temp.link_sql('arch', 'base', 'amends', 'rs5-arch', pg_temp.reviewed('arch', repeat('7', 64), 'base', repeat('3', 64))) INTO v;
  IF (SELECT count(*) FROM public.activity_events WHERE event_type = 'document_relationship_created'
       AND new_value->>'request_id' IN ('rs5-ref', 'rs5-sup', 'rs5-arch')) <> 3 THEN RAISE EXCEPTION 'RS5 inactive links not journaled'; END IF;
  -- Stale endpoint source: refused.
  PERFORM pg_temp.republish('amend', repeat('8', 64), 'v2');
  IF NOT pg_temp.expect_error(pg_temp.link_sql('amend', 'base', 'attached_to', 'rs5-stale',
      pg_temp.reviewed('amend', repeat('4', 64), 'base', repeat('3', 64))), '55000') THEN RAISE EXCEPTION 'RS5 stale endpoint'; END IF;
  -- Concurrent mutation: a relationship set read before another link is refused.
  IF NOT pg_temp.expect_error(format($q$SELECT public.apply_document_relationship_decision(%L, %L, %L, 'rs5-concurrent', 'link',
      %L::jsonb, %L::jsonb, %L::uuid[], %L::jsonb, %L::jsonb)$q$, pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
      jsonb_build_object('source_document_id', pg_temp.id('sup'), 'target_document_id', pg_temp.id('base'), 'relationship_type', 'attached_to'),
      pg_temp.view_documents(), ARRAY[v_rel], pg_temp.reviewed('sup', repeat('6', 64), 'base', repeat('3', 64)),
      jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('sup'), 'event_type',
        'document_relationship_created', 'old_value', NULL, 'new_value', '{}'::jsonb))), '55000') THEN
    RAISE EXCEPTION 'RS5 concurrent relationship change accepted'; END IF;
  -- Cross-project and cross-tenant endpoints: refused.
  IF NOT pg_temp.expect_error(pg_temp.link_sql('other_project_doc', 'base', 'amends', 'rs5-xp',
      pg_temp.reviewed('other_project_doc', repeat('2', 64), 'base', repeat('3', 64))), '42501') THEN RAISE EXCEPTION 'RS5 cross project'; END IF;
  IF NOT pg_temp.expect_error(pg_temp.link_sql('foreign', 'base', 'amends', 'rs5-xt',
      pg_temp.reviewed('foreign', repeat('9', 64), 'base', repeat('3', 64))), '42501') THEN RAISE EXCEPTION 'RS5 cross tenant'; END IF;
  -- Unlink: the edge goes and its journal entry is written in the same call.
  EXECUTE format($q$SELECT public.apply_document_relationship_decision(%L, %L, %L, 'rs5-unlink', 'unlink', %L::jsonb, %L::jsonb,
    %L::uuid[], %L::jsonb, %L::jsonb)$q$, pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
    jsonb_build_object('id', v_rel), pg_temp.view_documents(), pg_temp.view_relationships(),
    pg_temp.reviewed('amend', repeat('8', 64), 'base', repeat('3', 64)),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('amend'), 'event_type',
      'document_relationship_changed', 'old_value', jsonb_build_object('relationship_id', v_rel), 'new_value', '{"action":"removed"}'::jsonb))) INTO v;
  IF EXISTS (SELECT 1 FROM public.document_relationships WHERE id = v_rel)
     OR NOT EXISTS (SELECT 1 FROM public.activity_events WHERE event_type = 'document_relationship_changed'
       AND new_value->>'request_id' = 'rs5-unlink') THEN RAISE EXCEPTION 'RS5 unlink %', v; END IF;
  RAISE NOTICE 'RS5_RELATIONSHIP_DECISIONS_ATOMIC_AUDITED_SOURCE_BOUND=PASS';
END $$;

-- RS6 protected fields on creation and update.
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  IF NOT pg_temp.expect_error(format($q$INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type,
      authority_status) VALUES (gen_random_uuid(), %L, %L, 'x', 'rs/x', 'contract', 'active')$q$,
      pg_temp.id('org'), pg_temp.id('project')), '42501') THEN RAISE EXCEPTION 'RS6 insert authority_status'; END IF;
  IF NOT pg_temp.expect_error(format($q$UPDATE public.documents SET current_source_sha256 = %L WHERE id = %L$q$,
      repeat('0', 64), pg_temp.id('a')), '42501') THEN RAISE EXCEPTION 'RS6 forged current source'; END IF;
  -- An ordinary member insert (no authority fields) is unchanged.
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (gen_random_uuid(), pg_temp.id('org'), pg_temp.id('project'), 'plain', 'rs/plain', 'contract');
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RAISE NOTICE 'RS6_AUTHORITY_FIELDS_GUARDED_ON_INSERT_AND_UPDATE=PASS';
END $$;

-- RS7 an upload on a member's request (JWT role authenticated reaching the
-- SECURITY DEFINER artifact trigger) records the derived current source and
-- retires a stale rank; the same bytes keep the rank; a forged value is still
-- refused in that context.
DO $$
DECLARE v_doc uuid := gen_random_uuid(); v_doc2 uuid := gen_random_uuid(); v_art uuid; v record;
BEGIN
  INSERT INTO rs_ids VALUES ('rs7', v_doc), ('rs7b', v_doc2);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.id('org'), pg_temp.id('project'), 'rs7', 'rs/rs7', 'contract'),
           (v_doc2, pg_temp.id('org'), pg_temp.id('project'), 'rs7b', 'rs/rs7b', 'contract');
  PERFORM pg_temp.add_artifact('rs7', repeat('a', 64), 'v1');
  PERFORM pg_temp.add_artifact('rs7b', repeat('b', 64), 'v1');
  UPDATE public.documents SET operator_override_precedence = true, precedence_rank = 1,
      precedence_source_sha256 = current_source_sha256 WHERE id IN (v_doc, v_doc2);
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  v_art := pg_temp.add_artifact('rs7', repeat('c', 64), 'v2');
  PERFORM pg_temp.add_artifact('rs7b', repeat('b', 64), 'v2');
  SELECT * INTO v FROM public.documents WHERE id = v_doc;
  IF v.current_source_sha256 IS DISTINCT FROM repeat('c', 64) OR v.current_source_artifact_id IS DISTINCT FROM v_art
     OR v.precedence_rank IS NOT NULL OR v.operator_override_precedence OR v.precedence_source_sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'RS7 replacement on a member request: %', row_to_json(v);
  END IF;
  SELECT * INTO v FROM public.documents WHERE id = v_doc2;
  IF v.precedence_rank IS DISTINCT FROM 1 OR v.precedence_source_sha256 IS DISTINCT FROM repeat('b', 64) THEN
    RAISE EXCEPTION 'RS7 same bytes kept the rank: %', row_to_json(v);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.activity_events WHERE entity_id = v_doc AND event_type = 'document_precedence_changed'
      AND new_value->>'reason' = 'source_replaced') THEN RAISE EXCEPTION 'RS7 retirement journal'; END IF;
  IF NOT pg_temp.expect_error(format($q$UPDATE public.documents SET current_source_sha256 = %L WHERE id = %L$q$,
      repeat('d', 64), v_doc), '42501') THEN RAISE EXCEPTION 'RS7 forged current source in definer context'; END IF;
  IF NOT pg_temp.expect_error(format($q$UPDATE public.documents SET precedence_rank = NULL, operator_override_precedence = false,
      precedence_source_sha256 = NULL WHERE id = %L$q$, v_doc2), '42501') THEN RAISE EXCEPTION 'RS7 retirement of a current rank'; END IF;
  IF NOT pg_temp.expect_error(format($q$UPDATE public.documents SET precedence_rank = 2 WHERE id = %L$q$, v_doc2), '42501') THEN
    RAISE EXCEPTION 'RS7 rank change in definer context'; END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RAISE NOTICE 'RS7_MEMBER_UPLOAD_SYNCS_SOURCE_AND_RETIRES_STALE_RANK_ONLY=PASS';
END $$;
ROLLBACK;
