\set ON_ERROR_STOP 1
BEGIN;

-- Disposable only. Test formal proof independently of semantic verification,
-- then exercise A1 publication, A2 promotion and the current guarded reader.
INSERT INTO public.organizations (id, name)
VALUES ('ef260002-0000-4000-8000-000000000001', 'Semantic scope controls');
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable semantic scope controls';
SELECT set_config('request.jwt.claim.role', 'service_role', true);
CREATE FUNCTION pg_temp.scope_assert(
  p_label text, p_pages text[], p_field text, p_quote text, p_capture text,
  p_value jsonb, p_verified boolean
) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  v_pages jsonb;
  v_page integer;
  v_start integer;
  v_capture integer := strpos(p_quote, p_capture) - 1;
  v_path jsonb := jsonb_build_array('extraction', 'evidence_v1', 'structured_fields', p_field);
  v_snapshot jsonb;
  v_fact jsonb;
  v_organization constant uuid := 'ef260002-0000-4000-8000-000000000001';
  v_document uuid := gen_random_uuid();
  v_artifact uuid := gen_random_uuid();
  v_source_sha constant text := repeat('e', 64);
  v_storage_path text := 'semantic-scope/' || p_label || '.pdf';
  v_reservation record;
  v_publication record;
  v_generation record;
  v_proof boolean;
  v_served boolean;
BEGIN
  SELECT jsonb_agg(
    jsonb_build_object('page_number', n, 'text', page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page') ORDER BY n
  ) INTO v_pages FROM unnest(p_pages) WITH ORDINALITY AS page(page, n);
  SELECT n, strpos(page, p_quote) - 1 INTO STRICT v_page, v_start
    FROM unnest(p_pages) WITH ORDINALITY AS page(page, n)
   WHERE strpos(page, p_quote) > 0;
  v_snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1', 'page_text', v_pages,
    'structured_fields', jsonb_build_object(p_field, p_value), 'section_signals', '{}'::jsonb,
    'claim_spans', jsonb_build_array(jsonb_build_object(
      'id', 'scope', 'source_path', v_path, 'rule', 'evidence_v1.' || p_field || '@1',
      'layer', 'evidence_v1.page_text', 'page', v_page, 'start', v_start,
      'end', v_start + length(p_quote), 'quote', p_quote, 'capture_start', v_capture,
      'capture_end', v_capture + length(p_capture),
      'transform', CASE WHEN p_field = 'nte_amount' THEN 'decimal' ELSE 'any_date' END)))));
  v_fact := jsonb_build_object('field_key', p_field,
    'field_type', CASE WHEN p_field = 'nte_amount' THEN 'number' ELSE 'date' END,
    'field_value_number', CASE WHEN p_field = 'nte_amount' THEN p_value END,
    'field_value_date', CASE WHEN p_field <> 'nte_amount' THEN p_value END,
    'field_value_text', NULL, 'field_value_boolean', NULL, 'source', 'evidence_v1',
    'confidence', 0.85, 'data', NULL, 'created_by', NULL);
  IF NOT coalesce(extraction_authority_private.a2_claim_span_proves_formal(v_snapshot, v_path, 'scope', v_fact), false) THEN
    RAISE EXCEPTION '%: formal proof is invalid', p_label;
  END IF;
  v_proof := extraction_authority_private.a2_claim_span_proves(v_snapshot, v_path, 'scope', v_fact);
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_document, v_organization, p_label || '.pdf', v_storage_path, 'contract');
  INSERT INTO public.extraction_source_artifacts(
    id, organization_id, source_document_id, source_sha256, storage_object_version,
    media_type_sniffed, byte_length, storage_bucket, storage_path
  ) VALUES (v_artifact, v_organization, v_document, v_source_sha, 'v1', 'application/pdf', 1,
    'documents', v_storage_path);
  SELECT * INTO v_reservation FROM public.reserve_blob_extraction_publication(
    v_document, v_organization, 'insert', v_snapshot, NULL, NULL);
  SELECT * INTO v_publication FROM public.publish_verified_blob_extraction_reservation(
    v_reservation.reservation_id, 0, ARRAY[v_reservation.candidate_id], v_reservation.candidate_id,
    v_artifact, v_source_sha, 'v1', p_label || ':publication', 'ci');
  SELECT * INTO v_generation FROM public.promote_evidence_qualified_normalization(
    v_organization, v_document, v_publication.publication_id, p_label || ':promotion',
    jsonb_build_array(jsonb_build_object('source_path', v_path, 'evidence_ref', 'scope', 'fact', v_fact)));
  SELECT EXISTS (
    SELECT 1 FROM public.read_a2_current_document_facts(v_organization, v_document)
      WHERE field_key = p_field AND field_value_number = (p_value #>> '{}')::numeric
  ) INTO v_served;
  IF v_proof IS DISTINCT FROM p_verified OR v_served IS DISTINCT FROM p_verified THEN
    RAISE WARNING '%: expected verified=%, predicate=%, promotion=%, guarded read=%, withholding reason=%',
      p_label, p_verified, v_proof, v_generation.generation_status, v_served,
      extraction_authority_private.a2_contract_claim_withholding(v_snapshot, v_path, 'scope', v_fact);
    RETURN false;
  END IF;
  RAISE NOTICE '%=PASS (promotion=%, guarded read=%)', p_label, v_generation.generation_status, v_served;
  RETURN true;
END;
$$;

-- Report all six results before failing the gate on any mismatch.
DO $$
DECLARE
  claim constant text := 'Contractor compensation under this agreement shall not exceed $410,000.';
  example record;
  failed integer := 0;
BEGIN
  FOR example IN SELECT * FROM (VALUES
    ('APPROPRIATION_IN_LATER_ARTICLE',
      ARRAY[claim, 'The parties shall submit monthly invoices.',
        'No obligation to pay the contractor up to the stated ceiling arises unless the County appropriates funds for this agreement.'], false),
    ('BOARD_ROLL_CALL_IN_LATER_ARTICLE',
      ARRAY[claim, 'The parties shall submit monthly invoices.',
        E'THE CONTRACTOR MAY BILL UP TO THE STATED CEILING ONLY AFTER THE BOARD\nAPPROVES THIS AGREEMENT BY ROLL-CALL VOTE.'], false),
    ('SIGNED_APPROVAL_EVIDENCE',
      ARRAY['The Board approved this agreement by roll-call vote on March 2, 2026.' || E'\n\n' || claim], true),
    ('INDEPENDENT_LIABILITY_LIMIT_IN_RENEWAL',
      ARRAY[claim, 'During the renewal term, the insurance liability limit for equipment loss is $45,000.'], true),
    ('ANCILLARY_LIMIT_AND_AGGREGATE_RESTATED',
      ARRAY[claim, 'During the renewal term, the warranty liability limit is $45,000, and the aggregate compensation ceiling remains $410,000.'], true),
    ('RENEWAL_HAS_DIFFERENT_COMPENSATION_CAP',
      ARRAY[claim, 'During the renewal term, the contract compensation ceiling increases to $510,000.'], false)
  ) AS example(label, pages, verified) LOOP
    IF NOT pg_temp.scope_assert(example.label, example.pages, 'nte_amount',
        'not exceed $410,000', '410,000', '410000'::jsonb, example.verified) THEN
      failed := failed + 1;
    END IF;
  END LOOP;
  IF failed > 0 THEN
    RAISE EXCEPTION 'INDEPENDENT_SEMANTIC_SCOPE=FAIL (% mismatches)', failed;
  END IF;
END;
$$;
ROLLBACK;
