-- V1 user access policy (owner decision, 2026-12-03): EightForge has no
-- product RBAC yet. Every authenticated user of an organization has equal
-- access to customer-facing functionality within that organization and its
-- projects. This forward-only migration removes the customer-facing
-- organization-role predicate (owner/admin) from the five SQL writers that
-- still carried it, and nothing else:
--   1. submit_operator_improvement_request            (improvement submission)
--   2. approve_operator_improvement_disclosure        (explicit proposal approval)
--   3. replace_operator_improvement_disclosure        (explicit proposal revision)
--   4. approve_customer_header_mapping / transition_customer_header_mapping
--   5. spreadsheet_authority_private.operator_actor() (spreadsheet source and
--      contribution decisions)
-- Each body is the current definition copied verbatim with only the role
-- predicate removed. Kept unchanged: authentication (service_role or the
-- verified JWT), same-organization membership, project/document/request
-- scope, digest re-derivation, explicit-approval and confirmation contracts,
-- idempotency, append-only history, actor identity recorded on every row, and
-- every platform-owner, worker and service-role boundary. user_profiles.role
-- is still stored for a future, separately authorized RBAC phase; it simply
-- no longer gates customer-facing actions.

CREATE OR REPLACE FUNCTION public.submit_operator_improvement_request(
  p_organization_id uuid, p_actor_id uuid, p_project_id uuid, p_document_ids uuid[],
  p_statement text, p_request_kind text, p_idempotency_key uuid,
  p_request_id uuid, p_submission_id uuid, p_payload jsonb, p_payload_digest_sha256 text
)
RETURNS TABLE(request_id uuid, submission_id uuid, inserted boolean, outcome text,
  recurrence_of_submission_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing public.improvement_conversation_requests%ROWTYPE;
  v_submission_id uuid;
  v_recurrence uuid;
  v_statement_digest text;
  v_identity text;
  v_evidence_refs jsonb;
  v_documents uuid[];
  v_active_request uuid;
  v_active_submission uuid;
BEGIN
  IF p_organization_id IS NULL OR p_actor_id IS NULL OR p_project_id IS NULL
    OR p_idempotency_key IS NULL OR p_request_id IS NULL OR p_submission_id IS NULL
    OR p_request_kind NOT IN ('defect','enhancement','unsure')
    OR p_statement IS NULL OR char_length(btrim(p_statement)) NOT BETWEEN 1 AND 2000
    OR p_document_ids IS NULL OR cardinality(p_document_ids) > 10
    OR p_payload_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid operator improvement request' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(d ORDER BY d) INTO v_documents FROM unnest(p_document_ids) AS d;
  v_documents := coalesce(v_documents, '{}'::uuid[]);
  IF cardinality(v_documents) <> cardinality(p_document_ids) OR array_position(v_documents, NULL) IS NOT NULL
    OR (SELECT count(DISTINCT d) FROM unnest(v_documents) AS d) <> cardinality(v_documents) THEN
    RAISE EXCEPTION 'invalid improvement document scope' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles AS u WHERE u.id = p_actor_id
    AND u.organization_id = p_organization_id)
    OR NOT EXISTS (SELECT 1 FROM public.projects AS p WHERE p.id = p_project_id
      AND p.organization_id = p_organization_id)
    OR EXISTS (SELECT 1 FROM unnest(v_documents) AS d WHERE NOT EXISTS (
      SELECT 1 FROM public.documents AS doc WHERE doc.id = d AND doc.organization_id = p_organization_id
        AND doc.project_id = p_project_id AND doc.deleted_at IS NULL)) THEN
    RAISE EXCEPTION 'operator improvement scope unavailable' USING ERRCODE = '42501';
  END IF;
  v_statement_digest := encode(extensions.digest(convert_to(p_statement, 'UTF8'), 'sha256'), 'hex');
  SELECT coalesce(jsonb_agg('sha256:' || encode(extensions.digest(convert_to(d::text, 'UTF8'), 'sha256'), 'hex') ORDER BY d), '[]'::jsonb)
    INTO v_evidence_refs FROM unnest(v_documents) AS d;
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR (SELECT count(*) FROM jsonb_object_keys(p_payload)) <> 7
    OR p_payload->>'schemaVersion' IS DISTINCT FROM 'operator_improvement_v1'
    OR p_payload->>'signalKind' IS DISTINCT FROM 'operator_reported_improvement'
    OR p_payload->>'code' IS DISTINCT FROM 'operator_reported_improvement'
    OR p_payload->>'requestId' IS DISTINCT FROM p_request_id::text
    OR p_payload->>'requestKind' IS DISTINCT FROM p_request_kind
    OR p_payload->>'statementDigestSha256' IS DISTINCT FROM v_statement_digest
    OR p_payload->'evidenceRefs' IS DISTINCT FROM v_evidence_refs THEN
    RAISE EXCEPTION 'operator improvement payload mismatch' USING ERRCODE = '22023';
  END IF;

  -- Transport idempotency first (lock order: key, then identity, always).
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_organization_id::text || ':' || p_idempotency_key::text, 0));
  SELECT * INTO v_existing FROM public.improvement_conversation_requests AS r
    WHERE r.organization_id = p_organization_id AND r.idempotency_key = p_idempotency_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.submitted_by IS DISTINCT FROM p_actor_id OR v_existing.project_id IS DISTINCT FROM p_project_id
      OR v_existing.statement IS DISTINCT FROM p_statement OR v_existing.request_kind IS DISTINCT FROM p_request_kind
      OR v_existing.document_ids IS DISTINCT FROM v_documents THEN
      RAISE EXCEPTION 'operator improvement replay conflict' USING ERRCODE = '23505';
    END IF;
    SELECT s.id, s.recurrence_of_submission_id INTO v_submission_id, v_recurrence
      FROM public.improvement_signal_submissions AS s
      WHERE s.operator_request_id = v_existing.id AND s.organization_id = p_organization_id;
    IF v_submission_id IS NULL THEN
      RAISE EXCEPTION 'operator improvement replay incomplete' USING ERRCODE = '55000';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_submission_id, false, 'replayed'::text, v_recurrence;
    RETURN;
  END IF;

  -- Logical identity: serialize every equivalent submission in this
  -- organization and project, whatever its idempotency key.
  v_identity := public.operator_improvement_logical_identity(p_project_id, p_statement, v_documents);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'operator_improvement_identity:' || p_organization_id::text || ':' || v_identity, 0));

  SELECT r.id, s.id INTO v_active_request, v_active_submission
    FROM public.improvement_conversation_requests AS r
    JOIN public.improvement_signal_submissions AS s
      ON s.operator_request_id = r.id AND s.organization_id = r.organization_id
    WHERE r.organization_id = p_organization_id AND r.project_id = p_project_id
      AND public.operator_improvement_logical_identity(r.project_id, r.statement, r.document_ids) = v_identity
      AND public.operator_improvement_submission_state(s.id) = 'active'
    ORDER BY r.submitted_at, r.id
    LIMIT 1;
  IF v_active_request IS NOT NULL THEN
    RETURN QUERY SELECT v_active_request, v_active_submission, false, 'existing_active'::text,
      (SELECT s.recurrence_of_submission_id FROM public.improvement_signal_submissions AS s WHERE s.id = v_active_submission);
    RETURN;
  END IF;

  -- Recurrence: the most recent terminal equivalent request, when one exists.
  SELECT s.id INTO v_recurrence
    FROM public.improvement_conversation_requests AS r
    JOIN public.improvement_signal_submissions AS s
      ON s.operator_request_id = r.id AND s.organization_id = r.organization_id
    WHERE r.organization_id = p_organization_id AND r.project_id = p_project_id
      AND public.operator_improvement_logical_identity(r.project_id, r.statement, r.document_ids) = v_identity
    ORDER BY r.submitted_at DESC, r.id DESC
    LIMIT 1;

  INSERT INTO public.improvement_conversation_requests (
    id, organization_id, submitted_by, project_id, statement, statement_digest_sha256,
    request_kind, document_ids, idempotency_key)
  VALUES (p_request_id, p_organization_id, p_actor_id, p_project_id, p_statement,
    v_statement_digest, p_request_kind, v_documents, p_idempotency_key);
  INSERT INTO public.improvement_signal_submissions (
    id, organization_id, schema_version, signal_kind, signal_code, payload, payload_digest_sha256,
    read_bounds, submitted_by, operator_request_id, recurrence_of_submission_id)
  VALUES (p_submission_id, p_organization_id, 'operator_improvement_submission_v1',
    'operator_reported_improvement', 'operator_reported_improvement', p_payload,
    p_payload_digest_sha256, '{}'::jsonb, p_actor_id, p_request_id, v_recurrence);
  RETURN QUERY SELECT p_request_id, p_submission_id, true,
    CASE WHEN v_recurrence IS NULL THEN 'inserted' ELSE 'recurrence' END::text, v_recurrence;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_operator_improvement_disclosure(
  p_organization_id uuid, p_actor_id uuid, p_request_id uuid, p_disclosure_id uuid,
  p_approved_text text, p_approved_text_digest_sha256 text
)
RETURNS TABLE(disclosure_id uuid, approved_text_digest_sha256 text, revision integer, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_current public.improvement_request_disclosures%ROWTYPE;
BEGIN
  IF p_organization_id IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL OR p_disclosure_id IS NULL
    OR p_approved_text IS NULL OR char_length(p_approved_text) > 2000
    OR p_approved_text !~ '[^\t\n\v\f\r    -     　﻿]'
    OR p_approved_text_digest_sha256 IS NULL OR p_approved_text_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid improvement disclosure' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(extensions.digest(convert_to(p_approved_text, 'UTF8'), 'sha256'), 'hex');
  IF v_digest IS DISTINCT FROM p_approved_text_digest_sha256 THEN
    RAISE EXCEPTION 'improvement disclosure content mismatch' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles AS u WHERE u.id = p_actor_id
      AND u.organization_id = p_organization_id)
    OR NOT EXISTS (SELECT 1 FROM public.improvement_conversation_requests AS r
      WHERE r.id = p_request_id AND r.organization_id = p_organization_id) THEN
    RAISE EXCEPTION 'improvement disclosure scope unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('improvement_disclosure:' || p_request_id::text, 0));
  SELECT * INTO v_current FROM public.improvement_request_disclosures AS d
    WHERE d.request_id = p_request_id ORDER BY d.revision DESC LIMIT 1;
  IF v_current.id IS NOT NULL THEN
    IF v_current.approved_text_digest_sha256 IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'improvement disclosure already approved with different text' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_current.id, v_current.approved_text_digest_sha256, v_current.revision, false;
    RETURN;
  END IF;
  INSERT INTO public.improvement_request_disclosures (
    id, organization_id, request_id, approved_by, approved_text, approved_text_digest_sha256,
    purpose, recipient_scope, revision, supersedes_disclosure_id)
  VALUES (p_disclosure_id, p_organization_id, p_request_id, p_actor_id, p_approved_text, v_digest,
    'platform_improvement_triage', 'eightforge_platform_staff', 1, NULL);
  RETURN QUERY SELECT p_disclosure_id, v_digest, 1, true;
END;
$$;

CREATE OR REPLACE FUNCTION public.replace_operator_improvement_disclosure(
  p_organization_id uuid, p_actor_id uuid, p_project_id uuid, p_request_id uuid,
  p_supersedes_disclosure_id uuid, p_disclosure_id uuid,
  p_approved_text text, p_approved_text_digest_sha256 text
)
RETURNS TABLE(disclosure_id uuid, approved_text_digest_sha256 text, revision integer, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_current public.improvement_request_disclosures%ROWTYPE;
  v_replay public.improvement_request_disclosures%ROWTYPE;
  v_submission uuid;
BEGIN
  IF p_organization_id IS NULL OR p_actor_id IS NULL OR p_project_id IS NULL OR p_request_id IS NULL
    OR p_supersedes_disclosure_id IS NULL OR p_disclosure_id IS NULL
    OR p_approved_text IS NULL OR char_length(p_approved_text) > 2000
    OR p_approved_text !~ '[^\t\n\v\f\r    -     　﻿]'
    OR p_approved_text_digest_sha256 IS NULL OR p_approved_text_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid improvement disclosure replacement' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(extensions.digest(convert_to(p_approved_text, 'UTF8'), 'sha256'), 'hex');
  IF v_digest IS DISTINCT FROM p_approved_text_digest_sha256 THEN
    RAISE EXCEPTION 'improvement disclosure content mismatch' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles AS u WHERE u.id = p_actor_id
      AND u.organization_id = p_organization_id)
    OR NOT EXISTS (SELECT 1 FROM public.improvement_conversation_requests AS r
      WHERE r.id = p_request_id AND r.organization_id = p_organization_id AND r.project_id = p_project_id) THEN
    RAISE EXCEPTION 'improvement disclosure scope unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('improvement_disclosure:' || p_request_id::text, 0));
  SELECT * INTO v_replay FROM public.improvement_request_disclosures AS d
    WHERE d.request_id = p_request_id AND d.supersedes_disclosure_id = p_supersedes_disclosure_id;
  IF v_replay.id IS NOT NULL THEN
    IF v_replay.approved_text_digest_sha256 IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'improvement disclosure already replaced with different text' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, v_replay.approved_text_digest_sha256, v_replay.revision, false;
    RETURN;
  END IF;
  SELECT * INTO v_current FROM public.improvement_request_disclosures AS d
    WHERE d.request_id = p_request_id ORDER BY d.revision DESC LIMIT 1;
  IF v_current.id IS NULL OR v_current.id IS DISTINCT FROM p_supersedes_disclosure_id
    OR v_current.organization_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'improvement disclosure replacement is stale' USING ERRCODE = '23505';
  END IF;
  IF v_current.approved_text_digest_sha256 = v_digest THEN
    RAISE EXCEPTION 'improvement disclosure replacement is unchanged' USING ERRCODE = '22023';
  END IF;
  SELECT s.id INTO v_submission FROM public.improvement_signal_submissions AS s
    WHERE s.operator_request_id = p_request_id AND s.organization_id = p_organization_id;
  IF v_submission IS NULL OR public.operator_improvement_submission_state(v_submission) <> 'active' THEN
    RAISE EXCEPTION 'improvement request is no longer active' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.improvement_request_disclosures (
    id, organization_id, request_id, approved_by, approved_text, approved_text_digest_sha256,
    purpose, recipient_scope, revision, supersedes_disclosure_id)
  VALUES (p_disclosure_id, p_organization_id, p_request_id, p_actor_id, p_approved_text, v_digest,
    'platform_improvement_triage', 'eightforge_platform_staff', v_current.revision + 1, v_current.id);
  RETURN QUERY SELECT p_disclosure_id, v_digest, v_current.revision + 1, true;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_customer_header_mapping(p_organization_id uuid, p_actor_id uuid, p_revision_envelope_canonical_json text, p_verified_extraction_data jsonb)
 RETURNS TABLE(revision_id uuid, digest text, inserted boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v jsonb; m jsonb; e jsonb; s jsonb; x jsonb; page jsonb; refs jsonb;
  v_digest text; v_id uuid; v_predecessor uuid; v_head uuid; v_row record; v_doc record;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.user_profiles WHERE id=p_actor_id AND organization_id=p_organization_id FOR SHARE;
  IF NOT FOUND
    THEN RAISE EXCEPTION 'same-organization member required' USING ERRCODE='42501'; END IF;
  v := p_revision_envelope_canonical_json::jsonb; s := v->'scope';
  IF p_revision_envelope_canonical_json IS DISTINCT FROM public.customer_header_mapping_canonical_json(v)
    THEN RAISE EXCEPTION 'canonical envelope bytes required' USING ERRCODE='23514'; END IF;
  IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR v->>'domain' IS DISTINCT FROM 'eightforge.reviewed-customer-header-mapping'
    OR v->'schemaVersion' IS DISTINCT FROM '2'::jsonb OR v->>'organizationId' IS DISTINCT FROM p_organization_id::text
    OR v #>> '{humanApproval,actorId}' IS DISTINCT FROM p_actor_id::text
    OR jsonb_typeof(v->'mappings') IS DISTINCT FROM 'array' OR jsonb_array_length(v->'mappings') <> 1
    OR (v - ARRAY['domain','schemaVersion','organizationId','revisionId','scope','mappings','humanApproval','supersedesRevisionId']) <> '{}'::jsonb
    OR jsonb_typeof(v->'humanApproval') IS DISTINCT FROM 'object'
    OR ((v->'humanApproval') - ARRAY['actorId','approvedAt']) <> '{}'::jsonb
    OR s->>'interpretationBoundary' IS DISTINCT FROM 'priced_schedule_assembly_header'
    OR (s - ARRAY['interpretationBoundary','documentType','sourceSchemaIdentity']) <> '{}'::jsonb
    THEN RAISE EXCEPTION 'invalid reviewed mapping envelope' USING ERRCODE='23514'; END IF;
  m := v->'mappings'->0; e := m->'supportingEvidence';
  IF jsonb_typeof(m) IS DISTINCT FROM 'object' OR jsonb_typeof(e) IS DISTINCT FROM 'object'
    OR (m - ARRAY['sourceLabel','targetRole','supportingEvidence']) <> '{}'::jsonb
    OR NOT (e ?& ARRAY['organizationId','projectId','documentId','extractionId','sourceArtifactId','sourceSha256',
      'physicalPageNumber','pageRepresentationDigest','headerIndex','columnIndex','documentType','observedHeaderLabel',
      'orderedObservationIds','sourceSchemaIdentity'])
    OR (e - ARRAY['organizationId','projectId','documentId','extractionId','sourceArtifactId','sourceSha256',
      'physicalPageNumber','pageRepresentationDigest','headerIndex','columnIndex','documentType','observedHeaderLabel',
      'orderedObservationIds','sourceSchemaIdentity']) <> '{}'::jsonb
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['organizationId','projectId','documentId','extractionId','sourceArtifactId','sourceSha256',
      'pageRepresentationDigest','documentType','observedHeaderLabel','sourceSchemaIdentity']) key WHERE jsonb_typeof(e->key) IS DISTINCT FROM 'string')
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['physicalPageNumber','headerIndex','columnIndex']) key WHERE jsonb_typeof(e->key) IS DISTINCT FROM 'number')
    OR e->>'organizationId' IS DISTINCT FROM p_organization_id::text
    OR e->>'documentType' IS DISTINCT FROM s->>'documentType'
    OR e->>'sourceSchemaIdentity' IS DISTINCT FROM s->>'sourceSchemaIdentity'
    OR e->>'observedHeaderLabel' IS DISTINCT FROM m->>'sourceLabel'
    OR e->>'sourceSha256' !~ '^[a-f0-9]{64}$'
    OR e->>'pageRepresentationDigest' !~ '^[a-f0-9]{64}$'
    OR jsonb_typeof(e->'orderedObservationIds') IS DISTINCT FROM 'array'
    OR jsonb_array_length(e->'orderedObservationIds') NOT BETWEEN 1 AND 200
    THEN RAISE EXCEPTION 'mapping evidence scope mismatch' USING ERRCODE='23514'; END IF;
  v_id := (v->>'revisionId')::uuid; v_predecessor := (v->>'supersedesRevisionId')::uuid;
  v_digest := encode(extensions.digest(convert_to(p_revision_envelope_canonical_json,'UTF8'),'sha256'),'hex');
  -- Serialize the whole exact lookup key; hashes are advisory lock identifiers,
  -- while the full composite PRIMARY KEY remains the uniqueness authority.
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(p_organization_id,
    s->>'interpretationBoundary',s->>'documentType',s->>'sourceSchemaIdentity',m->>'sourceLabel')::text,0));
  SELECT * INTO v_row FROM public.customer_header_mapping_revisions r WHERE r.revision_id=v_id;
  IF FOUND THEN
    IF v_row.organization_id <> p_organization_id OR v_row.envelope_canonical_json IS DISTINCT FROM p_revision_envelope_canonical_json
      THEN RAISE EXCEPTION 'revision identity collision' USING ERRCODE='23505'; END IF;
    RETURN QUERY SELECT v_id,v_digest,false; RETURN;
  END IF;
  -- The application freshly re-runs B8.2a's full geometry/schema verifier.
  -- Holding source rows and comparing that exact verified blob closes the
  -- read/approve gap; no client may submit an extraction snapshot to the API.
  SELECT d.id,d.project_id,d.document_type INTO v_doc FROM public.documents d
    WHERE d.id=(e->>'documentId')::uuid AND d.organization_id=p_organization_id FOR SHARE;
  IF NOT FOUND OR v_doc.project_id IS DISTINCT FROM (e->>'projectId')::uuid
    OR v_doc.document_type IS DISTINCT FROM e->>'documentType'
    THEN RAISE EXCEPTION 'document ownership mismatch' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.projects WHERE id=v_doc.project_id AND organization_id=p_organization_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'project ownership mismatch' USING ERRCODE='23514'; END IF;
  SELECT data INTO x FROM public.document_extractions WHERE id=(e->>'extractionId')::uuid
    AND document_id=v_doc.id AND organization_id=p_organization_id AND field_key IS NULL FOR SHARE;
  IF NOT FOUND OR x IS DISTINCT FROM p_verified_extraction_data
    THEN RAISE EXCEPTION 'verified extraction changed' USING ERRCODE='object_not_in_prerequisite_state'; END IF;
  PERFORM 1 FROM public.extraction_source_artifacts WHERE id=(e->>'sourceArtifactId')::uuid
    AND source_document_id=v_doc.id AND organization_id=p_organization_id AND source_sha256=e->>'sourceSha256' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'artifact ownership mismatch' USING ERRCODE='23514'; END IF;
  x := x #> '{extraction,content_layers_v1,pdf}';
  page := x #> ARRAY['priced_schedule_reconstruction_v1','pages',e->>'headerIndex'];
  refs := page #> ARRAY['columns',e->>'columnIndex','header_source_refs'];
  IF x #>> '{layout_observations_v1,source_artifact_id}' IS DISTINCT FROM e->>'sourceArtifactId'
    OR page->>'physical_page_number' IS DISTINCT FROM e->>'physicalPageNumber'
    OR page #>> ARRAY['columns',e->>'columnIndex','header_text'] IS DISTINCT FROM m->>'sourceLabel'
    OR jsonb_typeof(refs) IS DISTINCT FROM 'array'
    OR (SELECT jsonb_agg(r->'observation_id' ORDER BY n) FROM jsonb_array_elements(refs) WITH ORDINALITY a(r,n))
       IS DISTINCT FROM e->'orderedObservationIds'
    OR (SELECT count(*) FROM jsonb_array_elements(x #> '{page_extraction_coverage_v1,pages}') c
      WHERE c->>'page_number'=e->>'physicalPageNumber' AND c->>'page_representation_digest'=e->>'pageRepresentationDigest') <> 1
    THEN RAISE EXCEPTION 'persisted header evidence mismatch' USING ERRCODE='23514'; END IF;
  SELECT r.revision_id INTO v_head FROM public.customer_header_mapping_revisions r
    WHERE r.organization_id=p_organization_id AND r.interpretation_boundary=s->>'interpretationBoundary'
      AND r.document_type=s->>'documentType' AND r.source_schema_identity=s->>'sourceSchemaIdentity'
      AND r.source_label=m->>'sourceLabel'
      AND NOT EXISTS (SELECT 1 FROM public.customer_header_mapping_revisions child WHERE child.supersedes_revision_id=r.revision_id);
  IF v_predecessor IS DISTINCT FROM v_head THEN RAISE EXCEPTION 'must supersede exact current chain head' USING ERRCODE='object_not_in_prerequisite_state'; END IF;
  INSERT INTO public.customer_header_mapping_revisions(revision_id,organization_id,interpretation_boundary,document_type,
    source_schema_identity,source_label,target_role,digest,envelope_canonical_json,approved_by,approved_at,supersedes_revision_id)
  VALUES(v_id,p_organization_id,s->>'interpretationBoundary',s->>'documentType',s->>'sourceSchemaIdentity',m->>'sourceLabel',
    m->>'targetRole',v_digest,p_revision_envelope_canonical_json,p_actor_id,(v #>> '{humanApproval,approvedAt}')::timestamptz,v_predecessor);
  INSERT INTO public.customer_header_mapping_events(organization_id,revision_id,action,actor_id,occurred_at)
    VALUES(p_organization_id,v_id,'approved',p_actor_id,(v #>> '{humanApproval,approvedAt}')::timestamptz);
  RETURN QUERY SELECT v_id,v_digest,true;
END $function$
;

CREATE OR REPLACE FUNCTION public.transition_customer_header_mapping(p_organization_id uuid, p_actor_id uuid, p_revision_id uuid, p_digest text, p_action text)
 RETURNS TABLE(event_id uuid, occurred_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r public.customer_header_mapping_revisions%ROWTYPE; v_active uuid; v_event uuid; v_at timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.user_profiles WHERE id=p_actor_id AND organization_id=p_organization_id FOR SHARE;
  IF NOT FOUND
    THEN RAISE EXCEPTION 'same-organization member required' USING ERRCODE='42501'; END IF;
  SELECT * INTO r FROM public.customer_header_mapping_revisions WHERE revision_id=p_revision_id AND organization_id=p_organization_id AND digest=p_digest;
  IF NOT FOUND THEN RAISE EXCEPTION 'exact revision not found' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(p_organization_id,r.interpretation_boundary,
    r.document_type,r.source_schema_identity,r.source_label)::text,0));
  SELECT a.revision_id INTO v_active FROM public.customer_header_mapping_active a WHERE a.organization_id=p_organization_id
    AND a.interpretation_boundary=r.interpretation_boundary AND a.document_type=r.document_type
    AND a.source_schema_identity=r.source_schema_identity AND a.source_label=r.source_label;
  v_at := clock_timestamp();
  IF p_action='activate' THEN
    IF EXISTS (SELECT 1 FROM public.customer_header_mapping_events e WHERE e.revision_id=p_revision_id AND e.action IN ('activated','withdrawn','superseded'))
      OR EXISTS (SELECT 1 FROM public.customer_header_mapping_revisions child WHERE child.supersedes_revision_id=p_revision_id)
      THEN RAISE EXCEPTION 'only unactivated current approved head may activate' USING ERRCODE='55000'; END IF;
    IF v_active IS NOT NULL AND NOT EXISTS (
      WITH RECURSIVE ancestors AS (
        SELECT predecessor.* FROM public.customer_header_mapping_revisions predecessor WHERE predecessor.revision_id=r.supersedes_revision_id
        UNION ALL
        SELECT predecessor.* FROM public.customer_header_mapping_revisions predecessor JOIN ancestors child
          ON predecessor.revision_id=child.supersedes_revision_id
      ) SELECT 1 FROM ancestors WHERE revision_id=v_active AND organization_id=p_organization_id
        AND interpretation_boundary=r.interpretation_boundary AND document_type=r.document_type
        AND source_schema_identity=r.source_schema_identity AND source_label=r.source_label)
      THEN RAISE EXCEPTION 'active predecessor changed' USING ERRCODE='object_not_in_prerequisite_state'; END IF;
    IF v_active IS NOT NULL THEN
      INSERT INTO public.customer_header_mapping_events(organization_id,revision_id,action,actor_id,occurred_at,related_revision_id)
        VALUES(p_organization_id,v_active,'superseded',p_actor_id,v_at,p_revision_id);
      DELETE FROM public.customer_header_mapping_active WHERE revision_id=v_active;
    END IF;
    INSERT INTO public.customer_header_mapping_active VALUES(p_organization_id,r.interpretation_boundary,r.document_type,r.source_schema_identity,r.source_label,p_revision_id);
    INSERT INTO public.customer_header_mapping_events(organization_id,revision_id,action,actor_id,occurred_at)
      VALUES(p_organization_id,p_revision_id,'activated',p_actor_id,v_at) RETURNING customer_header_mapping_events.event_id INTO v_event;
  ELSIF p_action='withdraw' THEN
    IF v_active IS DISTINCT FROM p_revision_id THEN RAISE EXCEPTION 'withdraw requires exact active revision' USING ERRCODE='object_not_in_prerequisite_state'; END IF;
    DELETE FROM public.customer_header_mapping_active WHERE revision_id=p_revision_id;
    INSERT INTO public.customer_header_mapping_events(organization_id,revision_id,action,actor_id,occurred_at)
      VALUES(p_organization_id,p_revision_id,'withdrawn',p_actor_id,v_at) RETURNING customer_header_mapping_events.event_id INTO v_event;
  ELSE RAISE EXCEPTION 'unknown mapping action' USING ERRCODE='22023'; END IF;
  RETURN QUERY SELECT v_event,v_at;
END $function$
;

CREATE OR REPLACE FUNCTION spreadsheet_authority_private.operator_actor()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_role text := coalesce(v_claims->>'role', auth.role());
  v_actor uuid := coalesce(nullif(v_claims->>'sub', '')::uuid, auth.uid());
BEGIN
  IF v_role IS DISTINCT FROM 'authenticated' OR v_actor IS NULL THEN
    RAISE EXCEPTION 'authenticated operator required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles p
    WHERE p.id = v_actor AND p.organization_id IS NOT NULL FOR SHARE) THEN
    RAISE EXCEPTION 'organization member required' USING ERRCODE = '42501';
  END IF;
  RETURN v_actor;
END;
$$;
