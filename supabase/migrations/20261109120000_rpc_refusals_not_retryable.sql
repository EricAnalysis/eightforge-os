-- RPC refusals that PostgREST would retry forever, made final.
--
-- PostgREST retries a request whose transaction fails with SQLSTATE 40001
-- (serialization_failure), and it does so indefinitely. Measured on a
-- disposable PostgREST 14.7: a function that RAISEs 40001 executed 3,918
-- times in 8 s with no response to the client, and kept executing after the
-- client gave up, pinning a pooled connection. 40P01 behaves the same.
--
-- These 13 functions used 40001 for deterministic business refusals (a lost
-- claim, a stale chain head, a changed decision history, a version
-- conflict). Re-running the same request can never succeed, so through
-- supabase-js the caller hung instead of receiving the conflict it maps.
--
-- Each function is re-created exactly as it stands after every prior
-- migration, including PR #305's 20261106120000 and 20261107195610 (taken from
-- pg_get_functiondef after a fresh replay of main plus #305), with one change:
-- those refusals now raise 55000
-- (object_not_in_prerequisite_state), which PostgREST returns once. Messages,
-- conditions, signatures, ownership and grants are unchanged (CREATE OR
-- REPLACE keeps owner and ACL). Callers map 55000 to the same outcomes they
-- mapped 40001 to, and keep accepting 40001.
--
-- Forward-only. No table, data, grant or signature change.
--
-- Lineage precondition. record_region_bound_human_fact_assertion below is
-- #305's definition. Applied without #305 it would install #305's body
-- without #305's helper; applied before #305, #305 would re-create the
-- function with 40001. Either way the result is wrong, so refuse instead.

DO $lineage$
BEGIN
  IF to_regprocedure('public.region_assertion_source_region_normal_form(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'apply after PR #305 (20261107195610_c1b_proposal_source_region_integrity): the region-bound assertion definition here is its successor'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END
$lineage$;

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
  PERFORM 1 FROM public.user_profiles WHERE id=p_actor_id AND organization_id=p_organization_id AND role IN ('owner','admin') FOR SHARE;
  IF NOT FOUND
    THEN RAISE EXCEPTION 'same-organization owner/admin required' USING ERRCODE='42501'; END IF;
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

CREATE OR REPLACE FUNCTION public.begin_workflow_repository_plan_provider_call(p_job_id uuid, p_claim_token uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.workflow_repository_plan_generation_jobs AS job
  SET provider_call_count = 1, provider_call_started_at = clock_timestamp()
  WHERE job.id = p_job_id AND job.status = 'claimed'
    AND job.claim_token = p_claim_token AND job.provider_call_count = 0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'repository plan generation claim lost or provider already started'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.confirm_linear_projection_delivery(p_correlation_id uuid, p_claim_token uuid, p_linear_issue_id text, p_linear_issue_identifier text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_linear_issue_id IS NULL OR btrim(p_linear_issue_id) = ''
    OR p_linear_issue_identifier IS NULL OR btrim(p_linear_issue_identifier) = '' THEN
    RAISE EXCEPTION 'Linear issue identity is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE public.linear_projection_correlations AS correlation
  SET status = 'projected', linear_issue_id = p_linear_issue_id,
      linear_issue_identifier = p_linear_issue_identifier, projected_at = now()
  WHERE correlation.id = p_correlation_id AND correlation.status = 'claimed'
    AND correlation.claim_token = p_claim_token;
  IF NOT FOUND THEN RAISE EXCEPTION 'Linear projection claim lost' USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fail_linear_projection_delivery(p_correlation_id uuid, p_claim_token uuid, p_failure_code text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_failure_code IS NULL OR btrim(p_failure_code) = '' OR char_length(p_failure_code) > 120 THEN
    RAISE EXCEPTION 'Linear projection failure code is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE public.linear_projection_correlations AS correlation
  SET status = 'failed', last_failure_code = p_failure_code,
      failure_count = correlation.failure_count + 1
  WHERE correlation.id = p_correlation_id AND correlation.status = 'claimed'
    AND correlation.claim_token = p_claim_token;
  IF NOT FOUND THEN RAISE EXCEPTION 'Linear projection claim lost' USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fail_workflow_repository_plan_generation_job(p_job_id uuid, p_claim_token uuid, p_failure_code text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_failure_code IS NULL OR p_failure_code !~ '^[a-z0-9_]{1,120}$' THEN
    RAISE EXCEPTION 'invalid repository plan generation failure code'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE public.workflow_repository_plan_generation_jobs AS job
  SET status = 'failed', failure_code = p_failure_code, completed_at = clock_timestamp()
  WHERE job.id = p_job_id AND job.status = 'claimed' AND job.claim_token = p_claim_token;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'repository plan generation claim lost' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.read_workflow_repository_plan_generation_signal_source(p_job_id uuid, p_claim_token uuid)
 RETURNS TABLE(submission_row jsonb, triage_row jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_job public.workflow_repository_plan_generation_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job
  FROM public.workflow_repository_plan_generation_jobs AS job
  WHERE job.id = p_job_id AND job.status = 'claimed' AND job.claim_token = p_claim_token;
  IF v_job.id IS NULL THEN
    RAISE EXCEPTION 'repository plan generation claim lost' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_job.triage_review_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT
    pg_catalog.jsonb_build_object(
      'id', submission.id, 'signal_kind', submission.signal_kind,
      'signal_code', submission.signal_code, 'payload', submission.payload),
    pg_catalog.jsonb_build_object(
      'id', triage.id, 'submission_id', triage.submission_id,
      'signal_kind', triage.signal_kind, 'triage_version', triage.triage_version,
      'disposition', triage.disposition, 'capability_scope', triage.capability_scope,
      'semantics_defect_class', triage.semantics_defect_class,
      'plan_classification', triage.plan_classification)
  FROM public.improvement_signal_triage_reviews AS triage
  JOIN public.improvement_signal_submissions AS submission
    ON submission.id = triage.submission_id
    AND submission.organization_id = triage.organization_id
    AND submission.signal_kind = triage.signal_kind
  WHERE triage.id = v_job.triage_review_id
    AND triage.triage_version = v_job.triage_version
    AND NOT EXISTS (
      SELECT 1 FROM public.improvement_signal_triage_reviews AS later
      WHERE later.submission_id = triage.submission_id
        AND later.triage_version > triage.triage_version);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.read_workflow_repository_plan_generation_source(p_job_id uuid, p_claim_token uuid)
 RETURNS TABLE(assessment_row jsonb, review_row jsonb, step_review_rows jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_job public.workflow_repository_plan_generation_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job
  FROM public.workflow_repository_plan_generation_jobs AS job
  WHERE job.id = p_job_id AND job.status = 'claimed' AND job.claim_token = p_claim_token;
  IF v_job.id IS NULL THEN
    RAISE EXCEPTION 'repository plan generation claim lost' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN QUERY
  SELECT
    pg_catalog.jsonb_build_object(
      'id', assessment.id, 'assessment_version', assessment.assessment_version,
      'source_submission_id', assessment.source_submission_id, 'assessment', assessment.assessment,
      'authority', assessment.authority, 'requires_human_review', assessment.requires_human_review,
      'created_at', assessment.created_at),
    pg_catalog.jsonb_build_object(
      'id', review.id, 'assessment_id', review.assessment_id,
      'assessment_version', review.assessment_version,
      'source_submission_id', review.source_submission_id, 'review_version', review.review_version,
      'reviewer_actor_id', review.reviewer_actor_id,
      'overall_disposition', review.overall_disposition,
      'reviewer_summary', review.reviewer_summary, 'created_at', review.created_at),
    (SELECT coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', step.id, 'review_id', step.review_id,
        'assessment_step_id', step.assessment_step_id,
        'proposed_classification', step.proposed_classification,
        'reviewed_classification', step.reviewed_classification,
        'disposition', step.disposition, 'reviewer_notes', step.reviewer_notes,
        'accepted_specification', step.accepted_specification, 'created_at', step.created_at)
      ORDER BY step.id), '[]'::jsonb)
     FROM public.workflow_assessment_step_reviews AS step WHERE step.review_id = review.id)
  FROM public.workflow_assessments AS assessment
  JOIN public.workflow_assessment_reviews AS review
    ON review.assessment_id = assessment.id
    AND review.assessment_version = assessment.assessment_version
  WHERE assessment.id = v_job.assessment_id
    AND assessment.assessment_version = v_job.assessment_version
    AND review.id = v_job.review_id AND review.review_version = v_job.review_version;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.record_fde_plan_review(p_base_snapshot_id uuid, p_base_digest_sha256 text, p_resolved_canonical_json text, p_resolved_digest_sha256 text, p_disposition text, p_rationale text, p_request_digest_sha256 text, p_actor_id uuid, p_resolutions jsonb, p_waivers jsonb, p_expected_review_version integer)
 RETURNS TABLE(review_id uuid, review_version integer, inserted boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_snapshot public.fde_plan_snapshots%ROWTYPE;
  v_existing public.fde_plan_reviews%ROWTYPE;
  v_version integer;
  v_review_id uuid;
  v_resolution jsonb;
  v_waiver jsonb;
  v_resolved jsonb;
  v_need_ids text[];
  v_ack constant text := 'I acknowledge that this information has not been independently verified. I understand that the proposed recommendation may rely on customer-provided information and that supporting evidence may still be required before implementation or activation.';
BEGIN
  IF auth.role() <> 'service_role' OR p_base_digest_sha256 !~ '^[a-f0-9]{64}$'
    OR p_resolved_digest_sha256 !~ '^[a-f0-9]{64}$' OR p_request_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'unauthorized FDE review write' USING ERRCODE='42501';
  END IF;
  IF p_resolved_digest_sha256 IS DISTINCT FROM encode(extensions.digest(convert_to(p_resolved_canonical_json,'UTF8'),'sha256'),'hex') THEN
    RAISE EXCEPTION 'resolved plan digest mismatch' USING ERRCODE='23514';
  END IF;
  v_resolved := p_resolved_canonical_json::jsonb;
  IF jsonb_typeof(p_resolutions) IS DISTINCT FROM 'array' OR jsonb_typeof(p_waivers) IS DISTINCT FROM 'array'
    OR p_disposition NOT IN ('approved','rejected','changes_requested')
    OR length(btrim(p_rationale)) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'invalid FDE review' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_snapshot FROM public.fde_plan_snapshots WHERE id=p_base_snapshot_id AND plan_digest_sha256=p_base_digest_sha256;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FDE review snapshot mismatch' USING ERRCODE='42501';
  END IF;
  -- Serialize currentness and version allocation with supplemental uploads.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_snapshot.source_submission_id::text,0));
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles p WHERE p.id=p_actor_id AND p.organization_id=v_snapshot.organization_id)
    OR v_snapshot.evidence_revision IS DISTINCT FROM (SELECT coalesce(max(d.evidence_revision),0) FROM public.fde_plan_supplemental_documents d WHERE d.source_submission_id=v_snapshot.source_submission_id)
    OR v_snapshot.assessment_version IS DISTINCT FROM (SELECT max(a.assessment_version) FROM public.workflow_assessments a WHERE a.source_submission_id=v_snapshot.source_submission_id)
    OR v_resolved->>'basePlanDigestSha256' IS DISTINCT FROM p_base_digest_sha256
    OR v_resolved->>'sourceSubmissionId' IS DISTINCT FROM v_snapshot.source_submission_id::text
    OR v_resolved->>'assessmentId' IS DISTINCT FROM v_snapshot.assessment_id::text
    OR (v_resolved->>'assessmentVersion')::integer IS DISTINCT FROM v_snapshot.assessment_version
    OR (v_resolved->>'evidenceRevision')::integer IS DISTINCT FROM v_snapshot.evidence_revision
    OR v_resolved->>'authority' IS DISTINCT FROM 'non_authoritative' THEN
    RAISE EXCEPTION 'FDE review source or actor mismatch' USING ERRCODE='42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_snapshot.plan_canonical_json::jsonb->'informationNeeds') need
    LEFT JOIN LATERAL (
      SELECT a.id FROM public.workflow_assessment_follow_up_answers a
      WHERE a.source_submission_id=v_snapshot.source_submission_id
        AND a.organization_id=v_snapshot.organization_id
        AND a.follow_up_id=substring(need->>'needKey' from 11) AND a.assessment_version<=v_snapshot.assessment_version
      ORDER BY a.revision DESC,a.id DESC LIMIT 1
    ) latest_answer ON true
    WHERE need->>'needKind'='follow_up'
      AND coalesce((SELECT pin->>'answerId' FROM jsonb_array_elements(v_snapshot.plan_canonical_json::jsonb #> '{pinnedInputs,answers}') pin
                    WHERE pin->>'followUpId'=substring(need->>'needKey' from 11) LIMIT 1),'')
        IS DISTINCT FROM coalesce(latest_answer.id::text,'')
  ) OR coalesce((SELECT r.id::text FROM public.workflow_assessment_reviews r
                  WHERE r.assessment_id=v_snapshot.assessment_id AND r.assessment_version=v_snapshot.assessment_version
                  ORDER BY r.review_version DESC LIMIT 1),'')
       IS DISTINCT FROM coalesce(v_snapshot.plan_canonical_json::jsonb #>> '{pinnedInputs,assessmentReview,reviewId}','') THEN
    RAISE EXCEPTION 'FDE plan source revisions changed' USING ERRCODE='23514';
  END IF;
  IF p_disposition='approved' AND (v_resolved->>'eligible' IS DISTINCT FROM 'true'
    OR v_resolved #>> '{deploymentApproach,state}' IS DISTINCT FROM 'candidate_pending_review'
    OR v_resolved #>> '{deploymentApproach,rung}' IS NULL
    OR jsonb_typeof(v_resolved->'blockers') IS DISTINCT FROM 'array'
    OR jsonb_array_length(v_resolved->'blockers') <> 0) THEN
    RAISE EXCEPTION 'FDE recommendation is not eligible' USING ERRCODE='23514';
  END IF;
  SELECT array_agg(n->>'needId') INTO v_need_ids FROM jsonb_array_elements(v_snapshot.plan_canonical_json::jsonb->'informationNeeds') n;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_resolutions) r WHERE NOT (r->>'needId'=ANY(coalesce(v_need_ids,'{}'::text[]))))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_waivers) w WHERE NOT (w->>'needId'=ANY(coalesce(v_need_ids,'{}'::text[]))))
    OR (SELECT count(*) FROM jsonb_array_elements(p_resolutions) r) <> (SELECT count(DISTINCT r->>'needId') FROM jsonb_array_elements(p_resolutions) r)
    OR (SELECT count(*) FROM jsonb_array_elements(p_waivers) w) <> (SELECT count(DISTINCT w->>'needId') FROM jsonb_array_elements(p_waivers) w) THEN
    RAISE EXCEPTION 'FDE need identity mismatch' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_waivers) w JOIN jsonb_array_elements(v_snapshot.plan_canonical_json::jsonb->'informationNeeds') n ON n->>'needId'=w->>'needId'
    WHERE n->>'needKind' NOT IN ('described_document','follow_up')
      OR w->>'acknowledgmentText' IS DISTINCT FROM v_ack OR w->>'acknowledgmentVersion' IS DISTINCT FROM 'fde_evidence_waiver_v1'
      OR w->>'acknowledged' IS DISTINCT FROM 'true') THEN
    RAISE EXCEPTION 'prohibited or unacknowledged FDE waiver' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_existing FROM public.fde_plan_reviews WHERE request_digest_sha256=p_request_digest_sha256;
  IF FOUND THEN
    IF v_existing.base_snapshot_id<>p_base_snapshot_id OR v_existing.base_plan_digest_sha256<>p_base_digest_sha256
      OR v_existing.resolved_plan_canonical_json<>p_resolved_canonical_json OR v_existing.disposition<>p_disposition
      OR v_existing.rationale<>p_rationale OR v_existing.reviewer_actor_id<>p_actor_id
      OR v_existing.resolutions_canonical_json<>p_resolutions::text OR v_existing.waivers_canonical_json<>p_waivers::text THEN
      RAISE EXCEPTION 'FDE review idempotency collision' USING ERRCODE='23505';
    END IF;
    RETURN QUERY SELECT v_existing.id,v_existing.review_version,false;
    RETURN;
  END IF;
  SELECT coalesce(max(r.review_version),0) INTO v_version FROM public.fde_plan_reviews r WHERE r.source_submission_id=v_snapshot.source_submission_id;
  -- A decision must be made against the decision history its reviewer actually saw.
  IF p_expected_review_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'FDE decision history changed' USING ERRCODE='object_not_in_prerequisite_state';
  END IF;
  v_version := v_version+1;
  INSERT INTO public.fde_plan_reviews (organization_id,source_submission_id,base_snapshot_id,base_plan_digest_sha256,
    resolved_plan_digest_sha256,resolved_plan_canonical_json,resolutions_canonical_json,waivers_canonical_json,
    review_version,reviewer_actor_id,disposition,rationale,request_digest_sha256)
  VALUES (v_snapshot.organization_id,v_snapshot.source_submission_id,p_base_snapshot_id,p_base_digest_sha256,
    p_resolved_digest_sha256,p_resolved_canonical_json,p_resolutions::text,p_waivers::text,
    v_version,p_actor_id,p_disposition,btrim(p_rationale),p_request_digest_sha256) RETURNING id INTO v_review_id;
  FOR v_resolution IN SELECT value FROM jsonb_array_elements(p_resolutions) LOOP
    INSERT INTO public.fde_plan_need_resolutions(review_id,need_id,base_snapshot_id,base_plan_digest_sha256,
      disposition,conclusion,rationale,source_refs,reviewer_actor_id,review_version)
    VALUES(v_review_id,v_resolution->>'needId',p_base_snapshot_id,p_base_digest_sha256,
      v_resolution->>'disposition',v_resolution->>'conclusion',v_resolution->>'rationale',
      coalesce(v_resolution->'sourceRefs','[]'::jsonb),p_actor_id,v_version);
  END LOOP;
  FOR v_waiver IN SELECT value FROM jsonb_array_elements(p_waivers) LOOP
    INSERT INTO public.fde_plan_evidence_waivers(review_id,organization_id,source_submission_id,base_snapshot_id,
      base_plan_digest_sha256,resolved_plan_digest_sha256,need_id,requirement,customer_statement,reason,source_refs,
      acknowledged_by_actor_id,acknowledgment_text,acknowledgment_version,acknowledged,review_version,request_digest_sha256)
    VALUES(v_review_id,v_snapshot.organization_id,v_snapshot.source_submission_id,p_base_snapshot_id,p_base_digest_sha256,
      p_resolved_digest_sha256,v_waiver->>'needId',v_waiver->>'requirement',v_waiver->>'customerStatement',
      v_waiver->>'reason',coalesce(v_waiver->'sourceRefs','[]'::jsonb),p_actor_id,
      v_waiver->>'acknowledgmentText',v_waiver->>'acknowledgmentVersion',true,v_version,p_request_digest_sha256);
  END LOOP;
  RETURN QUERY SELECT v_review_id,v_version,true;
END $function$
;

CREATE OR REPLACE FUNCTION public.record_fde_plan_supplemental_document(p_document jsonb, p_need_ids text[], p_actor_id uuid, p_base_snapshot_id uuid, p_upload_request_id uuid, p_upload_request_digest_sha256 text)
 RETURNS TABLE(document_id uuid, evidence_revision integer, inserted boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_snapshot public.fde_plan_snapshots%ROWTYPE;
  v_existing public.fde_plan_supplemental_documents%ROWTYPE;
  v_revision integer;
  v_doc_id uuid;
BEGIN
  IF auth.role() <> 'service_role' OR p_upload_request_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'unauthorized FDE evidence write' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_snapshot FROM public.fde_plan_snapshots WHERE id=p_base_snapshot_id;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.user_profiles p WHERE p.id=p_actor_id AND p.organization_id=v_snapshot.organization_id) THEN
    RAISE EXCEPTION 'FDE evidence scope mismatch' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(p_document) IS DISTINCT FROM 'object' OR jsonb_typeof(p_document->'provenance') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid FDE document' USING ERRCODE='22023';
  END IF;
  v_doc_id := (p_document->>'id')::uuid;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_snapshot.source_submission_id::text,0));
  SELECT * INTO v_existing FROM public.fde_plan_supplemental_documents WHERE upload_request_id=p_upload_request_id;
  IF FOUND THEN
    IF v_existing.source_submission_id<>v_snapshot.source_submission_id OR v_existing.organization_id<>v_snapshot.organization_id
      OR v_existing.base_snapshot_id<>p_base_snapshot_id OR v_existing.uploaded_by_actor_id<>p_actor_id
      OR v_existing.need_ids IS DISTINCT FROM p_need_ids
      OR v_existing.upload_request_digest_sha256 IS DISTINCT FROM p_upload_request_digest_sha256
      OR v_existing.content_sha256 IS DISTINCT FROM p_document->>'contentSha256'
      OR v_existing.original_filename IS DISTINCT FROM p_document->>'originalFilename' THEN
      RAISE EXCEPTION 'FDE upload idempotency collision' USING ERRCODE='23505';
    END IF;
    RETURN QUERY SELECT v_existing.id,v_existing.evidence_revision,false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.fde_plan_supplemental_documents d WHERE d.id=v_doc_id) THEN
    RAISE EXCEPTION 'FDE document id collision' USING ERRCODE='23505';
  END IF;
  IF v_snapshot.evidence_revision IS DISTINCT FROM
      (SELECT coalesce(max(d.evidence_revision),0) FROM public.fde_plan_supplemental_documents d
       WHERE d.source_submission_id=v_snapshot.source_submission_id)
    OR v_snapshot.assessment_version IS DISTINCT FROM
      (SELECT max(a.assessment_version) FROM public.workflow_assessments a
       WHERE a.source_submission_id=v_snapshot.source_submission_id) THEN
    RAISE EXCEPTION 'FDE upload base snapshot is stale' USING ERRCODE='object_not_in_prerequisite_state';
  END IF;
  SELECT coalesce(max(d.evidence_revision),0)+1 INTO v_revision FROM public.fde_plan_supplemental_documents d
    WHERE d.source_submission_id=v_snapshot.source_submission_id;
  INSERT INTO public.fde_plan_supplemental_documents (
    id,organization_id,source_submission_id,assessment_id,base_snapshot_id,evidence_revision,
    uploaded_by_actor_id,upload_request_id,upload_request_digest_sha256,need_ids,original_filename,media_type,
    byte_size,content_sha256,representation_digest_sha256,context_digest_sha256,storage_bucket,
    storage_path,storage_version,status,error,context,provenance
  ) VALUES (
    v_doc_id,v_snapshot.organization_id,v_snapshot.source_submission_id,v_snapshot.assessment_id,
    p_base_snapshot_id,v_revision,p_actor_id,p_upload_request_id,p_upload_request_digest_sha256,p_need_ids,
    p_document->>'originalFilename',p_document->>'mediaType',(p_document->>'byteSize')::bigint,
    p_document->>'contentSha256',p_document->>'representationDigestSha256',p_document->>'contextDigestSha256',
    'documents',p_document->>'storagePath',p_document->>'storageVersion',p_document->>'status',
    p_document->>'error',p_document->'context',p_document->'provenance'
  );
  RETURN QUERY SELECT v_doc_id,v_revision,true;
END $function$
;

CREATE OR REPLACE FUNCTION public.record_improvement_measurement_decision(p_snapshot_id uuid, p_expected_decision_version integer, p_decision text, p_rationale text, p_reviewer_actor_id uuid)
 RETURNS TABLE(decision_id uuid, decision_version integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_snapshot public.improvement_measurement_snapshots%ROWTYPE;
  v_current integer;
BEGIN
  IF p_snapshot_id IS NULL OR p_expected_decision_version IS NULL OR p_expected_decision_version < 0
     OR p_reviewer_actor_id IS NULL OR p_decision NOT IN ('resolved', 'recurred_confirmed', 'deferred')
     OR p_rationale IS NULL OR char_length(btrim(p_rationale)) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'invalid measurement decision' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_snapshot FROM public.improvement_measurement_snapshots AS snapshot WHERE snapshot.id = p_snapshot_id;
  IF v_snapshot.id IS NULL THEN
    RAISE EXCEPTION 'measurement snapshot not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('improvement_decision:' || v_snapshot.deployed_event_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.improvement_lifecycle_events AS completed
      WHERE completed.event_kind = 'measurement_completed'
        AND completed.deployed_event_id = v_snapshot.deployed_event_id
        AND completed.measurement_snapshot_id = v_snapshot.id) THEN
    RAISE EXCEPTION 'only the completed measurement can be decided' USING ERRCODE = 'B8407';
  END IF;
  IF (p_decision = 'resolved' AND v_snapshot.outcome <> 'resolution_candidate')
     OR (p_decision = 'recurred_confirmed' AND v_snapshot.outcome <> 'recurred') THEN
    RAISE EXCEPTION 'decision % is not allowed for outcome %', p_decision, v_snapshot.outcome USING ERRCODE = 'B8408';
  END IF;
  SELECT coalesce(max(decision.decision_version), 0) INTO v_current
  FROM public.improvement_measurement_decisions AS decision
  WHERE decision.deployed_event_id = v_snapshot.deployed_event_id;
  IF v_current <> p_expected_decision_version THEN
    RAISE EXCEPTION 'decision version conflict' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles AS profile WHERE profile.id = p_reviewer_actor_id) THEN
    RAISE EXCEPTION 'reviewer not found' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  INSERT INTO public.improvement_measurement_decisions AS decision (
    deployed_event_id, snapshot_id, decision_version, decision, rationale, reviewer_actor_id)
  VALUES (v_snapshot.deployed_event_id, v_snapshot.id, v_current + 1, p_decision, btrim(p_rationale),
    p_reviewer_actor_id)
  RETURNING decision.id, decision.decision_version;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.record_region_bound_human_fact_assertion(p_organization_id uuid, p_actor_id uuid, p_source_document_id uuid, p_fact_key text, p_asserted_value jsonb, p_status text, p_reason text, p_source_artifact_id uuid, p_physical_page_number integer, p_source_region jsonb, p_page_representation_digest text, p_parser_version text, p_source_observation_ids text[], p_original_source_text text, p_anchor_key text, p_review_origin text, p_forgewing_proposal_id text, p_supersedes_assertion_id uuid, p_request_digest_sha256 text, p_customer_mapping_evidence jsonb DEFAULT NULL::jsonb, p_source_extraction_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(assertion_id uuid, inserted boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_existing record;
  v_head_count integer;
  v_head_id uuid;
  v_proposal record;
  v_asserted_rate_row jsonb;
  v_origin text;
  v_source_extraction_id uuid;
  v_proposal_snapshot_id text;
  v_proposal_organization_id uuid;
  v_source_identity jsonb;
  v_source_revision text;
  v_source_environment text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_request_digest_sha256 IS NULL OR p_request_digest_sha256 !~ '^[0-9a-f]{64}$'
     OR p_page_representation_digest IS NULL OR p_page_representation_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid region assertion identity' USING ERRCODE = '22023';
  END IF;
  IF p_fact_key IS NULL OR btrim(p_fact_key) = '' OR p_anchor_key IS NULL OR btrim(p_anchor_key) = ''
     OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'region assertion requires fact key, anchor and reason' USING ERRCODE = '22023';
  END IF;
  -- The caller never chooses an AI origin. Without a proposal the value is
  -- the operator's own; with one, this function decides how it was used.
  IF p_forgewing_proposal_id IS NULL THEN
    IF p_review_origin IS DISTINCT FROM 'operator_entered' THEN
      RAISE EXCEPTION 'only operator_entered is accepted without a proposal' USING ERRCODE = '22023';
    END IF;
  ELSIF p_review_origin IS DISTINCT FROM 'ai_proposed' OR p_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'a cited proposal requires review origin ai_proposed on an active value'
      USING ERRCODE = '22023';
  END IF;
  IF p_status NOT IN ('active', 'withdrawn')
     OR (p_status = 'withdrawn') <> (p_asserted_value IS NULL)
     OR (p_status = 'withdrawn' AND p_supersedes_assertion_id IS NULL) THEN
    RAISE EXCEPTION 'region assertion status incoherent' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_organization_id::text || '|' || p_source_document_id::text || '|' || p_fact_key || '|' || p_anchor_key, 0));

  IF NOT EXISTS (SELECT 1 FROM public.documents
                 WHERE id = p_source_document_id AND organization_id = p_organization_id) THEN
    RAISE EXCEPTION 'document outside actor organization' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles
                 WHERE id = p_actor_id AND organization_id = p_organization_id) THEN
    RAISE EXCEPTION 'actor not found in organization' USING ERRCODE = '42501';
  END IF;

  -- Resolve the same producer for both replay and insertion. A proposal pins
  -- its own extraction; the caller cannot replace it with a different one.
  IF p_forgewing_proposal_id IS NOT NULL THEN
    SELECT extraction_snapshot_id, organization_id
      INTO v_proposal_snapshot_id, v_proposal_organization_id
    FROM public.forgewing_recovery_proposals
    WHERE proposal_id = p_forgewing_proposal_id AND proposal_version = 3;
    IF v_proposal_organization_id IS NOT NULL
       AND v_proposal_organization_id IS DISTINCT FROM p_organization_id THEN
      RAISE EXCEPTION 'cited proposal belongs to another organization' USING ERRCODE = '42501';
    END IF;
    IF v_proposal_snapshot_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_source_extraction_id := v_proposal_snapshot_id::uuid;
    END IF;
  ELSE
    v_source_extraction_id := p_source_extraction_id;
  END IF;
  IF v_source_extraction_id IS NULL THEN
    RAISE EXCEPTION 'verified source extraction required' USING ERRCODE = '23514';
  END IF;
  SELECT e.data #> '{extraction,runtime_identity_v1,identity}' INTO v_source_identity
  FROM public.document_extractions e
  WHERE e.id = v_source_extraction_id AND e.document_id = p_source_document_id
    AND e.organization_id = p_organization_id AND e.field_key IS NULL
    AND coalesce(e.data #>> '{extraction,content_layers_v1,pdf,layout_observations_v1,source_artifact_id}',
      e.data #>> '{extraction,physical_page_provenance_v1,source_artifact_id}') = p_source_artifact_id::text;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source extraction does not bind to document and artifact' USING ERRCODE = '23514';
  END IF;
  v_source_revision := CASE WHEN v_source_identity->>'deployment_revision' ~ '^[a-f0-9]{40}$'
    THEN v_source_identity->>'deployment_revision' END;
  v_source_environment := CASE WHEN v_source_revision IS NOT NULL
    AND v_source_identity->>'deployment_environment' IN ('production', 'preview', 'development')
    THEN v_source_identity->>'deployment_environment' END;

  SELECT * INTO v_existing FROM public.human_fact_assertions
    WHERE request_digest_sha256 = p_request_digest_sha256;
  IF FOUND THEN
    IF v_existing.organization_id IS DISTINCT FROM p_organization_id
       OR v_existing.actor_id IS DISTINCT FROM p_actor_id
       OR v_existing.source_document_id IS DISTINCT FROM p_source_document_id
       OR v_existing.fact_key IS DISTINCT FROM p_fact_key
       OR v_existing.anchor_key IS DISTINCT FROM p_anchor_key
       OR v_existing.asserted_value IS DISTINCT FROM p_asserted_value
       OR v_existing.status IS DISTINCT FROM p_status
       OR v_existing.page_representation_digest IS DISTINCT FROM p_page_representation_digest
       OR v_existing.supersedes_assertion_id IS DISTINCT FROM p_supersedes_assertion_id
       OR v_existing.forgewing_proposal_id IS DISTINCT FROM p_forgewing_proposal_id
       OR v_existing.customer_mapping_evidence IS DISTINCT FROM p_customer_mapping_evidence
       OR v_existing.reason IS DISTINCT FROM btrim(p_reason)
       OR v_existing.source_artifact_id IS DISTINCT FROM p_source_artifact_id
       OR v_existing.physical_page_number IS DISTINCT FROM p_physical_page_number
       OR v_existing.source_region IS DISTINCT FROM p_source_region
       OR v_existing.parser_version IS DISTINCT FROM p_parser_version
       OR (SELECT array_agg(DISTINCT id ORDER BY id) FROM unnest(v_existing.source_observation_ids) id)
          IS DISTINCT FROM
          (SELECT array_agg(DISTINCT id ORDER BY id) FROM unnest(p_source_observation_ids) id)
       OR v_existing.original_source_text IS DISTINCT FROM p_original_source_text
       OR v_existing.source_extraction_id IS DISTINCT FROM v_source_extraction_id THEN
      RAISE EXCEPTION 'region assertion request digest collision' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, false;
    RETURN;
  END IF;

  IF NOT public.is_valid_customer_mapping_assertion_evidence(p_customer_mapping_evidence, p_organization_id, p_source_document_id, p_physical_page_number, p_page_representation_digest,p_source_observation_ids,p_source_artifact_id) THEN
    RAISE EXCEPTION 'historical mapping evidence mismatch' USING ERRCODE = '23514';
  END IF;
  v_origin := 'operator_entered';
  IF p_forgewing_proposal_id IS NOT NULL THEN
    SELECT * INTO v_proposal FROM public.forgewing_recovery_proposals
      WHERE proposal_id = p_forgewing_proposal_id AND proposal_version = 3 FOR UPDATE;
    IF NOT FOUND OR v_proposal.recovery_type IS DISTINCT FROM 'priced_value_reading'
       OR v_proposal.authority IS DISTINCT FROM 'non_authoritative' THEN
      RAISE EXCEPTION 'cited proposal is not a value-reading proposal' USING ERRCODE = '23514';
    END IF;
    IF v_proposal.organization_id IS DISTINCT FROM p_organization_id THEN
      RAISE EXCEPTION 'cited proposal belongs to another organization' USING ERRCODE = '42501';
    END IF;
    IF v_proposal.source_document_id IS DISTINCT FROM p_source_document_id
       OR v_proposal.project_id IS DISTINCT FROM (
         SELECT document.project_id FROM public.documents document WHERE document.id = p_source_document_id)
       OR v_proposal.source_artifact_id IS DISTINCT FROM p_source_artifact_id THEN
      RAISE EXCEPTION 'cited proposal is bound to another document' USING ERRCODE = '23514';
    END IF;
    IF v_proposal.fact_key IS DISTINCT FROM p_fact_key
       OR v_proposal.anchor_key IS DISTINCT FROM p_anchor_key THEN
      RAISE EXCEPTION 'cited proposal is bound to another anchor' USING ERRCODE = '23514';
    END IF;
    IF v_proposal.physical_page_number IS DISTINCT FROM p_physical_page_number
       OR v_proposal.page_representation_digest IS DISTINCT FROM p_page_representation_digest THEN
      RAISE EXCEPTION 'cited proposal is stale for this page representation' USING ERRCODE = '23514';
    END IF;
    IF (SELECT array_agg(DISTINCT id ORDER BY id) FROM unnest(v_proposal.source_observation_ids) id)
       IS DISTINCT FROM
       (SELECT array_agg(DISTINCT id ORDER BY id) FROM unnest(p_source_observation_ids) id) THEN
      RAISE EXCEPTION 'cited proposal cites other source observations' USING ERRCODE = '23514';
    END IF;
    IF public.region_assertion_source_region_normal_form(v_proposal.source_region) IS NULL
       OR public.region_assertion_source_region_normal_form(p_source_region) IS NULL
       OR public.region_assertion_source_region_normal_form(v_proposal.source_region)
          IS DISTINCT FROM public.region_assertion_source_region_normal_form(p_source_region) THEN
      RAISE EXCEPTION 'cited proposal source region differs from reviewed region' USING ERRCODE = '23514';
    END IF;
    IF v_proposal.reading_outcome IS DISTINCT FROM 'value' THEN
      RAISE EXCEPTION 'an unreadable reading proposes no value' USING ERRCODE = '23514';
    END IF;
    -- Share the proposal row lock with rejection/deferral recording. A prior
    -- disposition blocks a new citation, including an edited value. Exact
    -- assertion replay returned above and never rewrites existing truth.
    IF EXISTS (
      SELECT 1 FROM public.forgewing_recovery_proposal_reviews review
      WHERE review.proposal_row_id = v_proposal.id
        AND review.disposition IN ('rejected', 'deferred')
    ) THEN
      RAISE EXCEPTION 'cited value-reading proposal is rejected or deferred' USING ERRCODE = '23514';
    END IF;
    v_asserted_rate_row := public.forgewing_rate_row_normal_form(p_asserted_value);
    IF v_asserted_rate_row IS NULL THEN
      RAISE EXCEPTION 'asserted value is not a rate row' USING ERRCODE = '22023';
    END IF;
    v_origin := CASE WHEN v_asserted_rate_row = v_proposal.proposed_rate_row
      THEN 'ai_proposed_operator_approved' ELSE 'ai_proposed_operator_modified' END;
  END IF;

  -- One linear chain per (document, fact_key, anchor_key). A new row must
  -- supersede exactly the current head, so two competing active values are
  -- never created through this function.
  SELECT count(*), min(h.id::text)::uuid INTO v_head_count, v_head_id
    FROM public.human_fact_assertions h
    WHERE h.organization_id = p_organization_id
      AND h.source_binding = 'region_bound'
      AND h.source_document_id = p_source_document_id
      AND h.fact_key = p_fact_key
      AND h.anchor_key = p_anchor_key
      AND NOT EXISTS (
        SELECT 1 FROM public.human_fact_assertions s
        WHERE s.organization_id = h.organization_id AND s.supersedes_assertion_id = h.id);
  IF v_head_count > 1 THEN
    RAISE EXCEPTION 'region assertion chain is ambiguous' USING ERRCODE = '23505';
  END IF;
  IF p_supersedes_assertion_id IS DISTINCT FROM (CASE WHEN v_head_count = 1 THEN v_head_id END) THEN
    RAISE EXCEPTION 'region assertion must supersede the current chain head' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  INSERT INTO public.human_fact_assertions(
    organization_id, source_document_id, fact_key, asserted_value, source_binding,
    supersedes_assertion_id, actor_id, reason, status,
    source_artifact_id, physical_page_number, source_region, page_representation_digest,
    parser_version, source_observation_ids, original_source_text, anchor_key,
    review_origin, forgewing_proposal_id, request_digest_sha256, customer_mapping_evidence,
    source_extraction_id, source_deployment_revision, source_deployment_environment)
  VALUES (
    p_organization_id, p_source_document_id, p_fact_key, p_asserted_value, 'region_bound',
    p_supersedes_assertion_id, p_actor_id, btrim(p_reason), p_status,
    p_source_artifact_id, p_physical_page_number, p_source_region, p_page_representation_digest,
    p_parser_version, p_source_observation_ids, p_original_source_text, p_anchor_key,
    v_origin, p_forgewing_proposal_id, p_request_digest_sha256, p_customer_mapping_evidence,
    v_source_extraction_id, v_source_revision, v_source_environment)
  RETURNING id INTO assertion_id;
  inserted := true;
  RETURN NEXT;
END $function$
;

CREATE OR REPLACE FUNCTION public.succeed_workflow_repository_plan_generation_job(p_job_id uuid, p_claim_token uuid, p_plan_v2_run_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_job public.workflow_repository_plan_generation_jobs%ROWTYPE;
  v_plan public.workflow_repository_plan_v2_runs%ROWTYPE;
BEGIN
  SELECT * INTO v_job FROM public.workflow_repository_plan_generation_jobs AS job
  WHERE job.id = p_job_id AND job.status = 'claimed' AND job.claim_token = p_claim_token
  FOR UPDATE;
  IF v_job.id IS NULL THEN
    RAISE EXCEPTION 'repository plan generation claim lost' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT * INTO v_plan FROM public.workflow_repository_plan_v2_runs AS plan
  WHERE plan.id = p_plan_v2_run_id;
  IF v_plan.id IS NULL
    OR v_plan.assessment_id IS DISTINCT FROM v_job.assessment_id
    OR v_plan.assessment_version IS DISTINCT FROM v_job.assessment_version
    OR v_plan.review_id IS DISTINCT FROM v_job.review_id
    OR v_plan.review_version IS DISTINCT FROM v_job.review_version
    OR v_plan.triage_review_id IS DISTINCT FROM v_job.triage_review_id
    OR v_plan.triage_version IS DISTINCT FROM v_job.triage_version
    OR v_plan.implementation_plan_v1_digest_sha256 <> v_job.implementation_plan_v1_digest_sha256
    OR v_plan.plan_v2_canonical_json::jsonb #>> '{guidance,classification}' <> v_job.classification
    OR (v_plan.plan_v2_canonical_json::jsonb #>> '{providerProvenance,callCount}')::integer <> v_job.provider_call_count
    OR ((v_plan.raw_evidence_id IS NOT NULL) <> (v_job.provider_call_count = 1)) THEN
    RAISE EXCEPTION 'repository plan generation result identity mismatch'
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.workflow_repository_plan_generation_jobs AS job
  SET status = 'succeeded', plan_v2_run_id = v_plan.id,
      plan_v2_digest_sha256 = v_plan.plan_v2_digest_sha256,
      completed_at = clock_timestamp()
  WHERE job.id = v_job.id;
END;
$function$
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
  PERFORM 1 FROM public.user_profiles WHERE id=p_actor_id AND organization_id=p_organization_id AND role IN ('owner','admin') FOR SHARE;
  IF NOT FOUND
    THEN RAISE EXCEPTION 'same-organization owner/admin required' USING ERRCODE='42501'; END IF;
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
