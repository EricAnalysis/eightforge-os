-- Governing source availability upgrade control (post).
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
SET mode = 'authoritative', reason = 'disposable independent semantics';
SELECT set_config('request.jwt.claim.role', 'service_role', true);

CREATE FUNCTION pg_temp.publish_ceiling(
  org uuid, doc uuid, previous_version integer, amount numeric, pages text[], revision text
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  path text := 'ceiling/' || doc;
  source_sha text := encode(sha256(convert_to(array_to_string(pages, E'\n') || revision, 'UTF8')), 'hex');
  source_art uuid := gen_random_uuid();
  source_path jsonb := '["extraction","evidence_v1","structured_fields","nte_amount"]';
  physical_pages jsonb;
  quote text := substring(pages[1] FROM 'not exceed \$[0-9,]+(?:\.[0-9]{2})?');
  snapshot jsonb;
  candidate jsonb;
  reserved record;
  candidate_ids uuid[];
  published record;
  promoted record;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('page_number', ord, 'text', page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page') ORDER BY ord) INTO physical_pages
  FROM unnest(pages) WITH ORDINALITY AS p(page, ord);
  snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1', 'page_text', physical_pages, 'section_signals', '{}'::jsonb,
    'structured_fields', jsonb_build_object('nte_amount', amount),
    'claim_spans', jsonb_build_array(jsonb_build_object(
      'id', 'nte-span', 'source_path', source_path, 'rule', 'evidence_v1.nte_amount@1',
      'transform', 'decimal', 'layer', 'evidence_v1.page_text', 'page', 1,
      'start', strpos(pages[1], quote) - 1, 'end', strpos(pages[1], quote) - 1 + length(quote),
      'quote', quote, 'capture_start', strpos(quote, '$'), 'capture_end', length(quote))))));
  candidate := jsonb_build_array(jsonb_build_object('source_path', source_path, 'evidence_ref', 'nte-span',
    'fact', jsonb_build_object('field_key', 'nte_amount', 'field_type', 'number', 'field_value_number', amount,
      'source', 'evidence_v1', 'confidence', 0.85)));
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (source_art, org, doc, source_sha, revision, 'application/pdf', 100, 'documents', path);
  SELECT * INTO reserved FROM public.reserve_blob_extraction_publication(doc, org, 'insert', snapshot, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at DESC NULLS FIRST, id DESC) INTO candidate_ids
  FROM (
    SELECT id, created_at FROM public.document_extractions WHERE document_id = doc AND field_key IS NULL
    UNION ALL SELECT reserved.candidate_id, reserved.candidate_created_at
  ) AS inventory;
  SELECT * INTO published FROM public.publish_verified_blob_extraction_reservation(reserved.reservation_id,
    previous_version, candidate_ids, reserved.candidate_id, source_art, source_sha, revision, revision, 'regression');
  SELECT * INTO promoted FROM public.promote_evidence_qualified_normalization(
    org, doc, published.publication_id, 'ceiling:' || doc || ':' || revision, candidate);
  RETURN promoted.generation_id;
END $$;
CREATE FUNCTION pg_temp.publish_pages(org uuid, doc uuid, prev integer, pages text[], revision text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE physical jsonb; source_art uuid := gen_random_uuid();
  source_sha text := encode(sha256(convert_to(array_to_string(pages, E'\n') || revision, 'UTF8')), 'hex');
  reserved record; ids uuid[]; published record; promoted record; snapshot jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('page_number', ord, 'text', page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page') ORDER BY ord) INTO physical FROM unnest(pages) WITH ORDINALITY AS p(page, ord);
  snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1', 'page_text', physical, 'section_signals', '{}'::jsonb,
    'structured_fields', '{}'::jsonb, 'claim_spans', '[]'::jsonb)));
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (source_art, org, doc, source_sha, revision, 'application/pdf', 100, 'documents', 'ceiling/' || doc);
  SELECT * INTO reserved FROM public.reserve_blob_extraction_publication(doc, org, 'insert', snapshot, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at DESC NULLS FIRST, id DESC) INTO ids FROM (
    SELECT id, created_at FROM public.document_extractions WHERE document_id = doc AND field_key IS NULL
    UNION ALL SELECT reserved.candidate_id, reserved.candidate_created_at) x;
  SELECT * INTO published FROM public.publish_verified_blob_extraction_reservation(reserved.reservation_id,
    prev, ids, reserved.candidate_id, source_art, source_sha, revision, revision, 'regression');
  SELECT * INTO promoted FROM public.promote_evidence_qualified_normalization(
    org, doc, published.publication_id, 'pages:' || doc || ':' || revision, '[]'::jsonb);
  RETURN promoted.generation_id;
END $$;


DO $$
DECLARE q record;
BEGIN
  -- Nothing recorded changes: candidates, verdicts, generation status, revocations.
  IF EXISTS (SELECT 1 FROM public.availability_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal AND c.fact = e.fact
       AND c.evidence_verdict = e.evidence_verdict AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      WHERE c.generation_id IS NULL)
     OR EXISTS (SELECT 1 FROM public.availability_upgrade_generations o
      LEFT JOIN public.source_output_generations g ON g.id = o.id AND g.status = o.status WHERE g.id IS NULL) THEN
    RAISE EXCEPTION 'recorded history changed';
  END IF;
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations)
     <> (SELECT count(*) FROM public.availability_upgrade_revocations)
     OR EXISTS (SELECT 1 FROM public.availability_upgrade_revocations o LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
       ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'the revocation ledger changed';
  END IF;
  -- The existing current qualifier stays current and keeps its sentence.
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600002')
      WHERE document_id = 'a0d18000-0000-4000-8000-000000600012' AND availability = 'current' AND strpos(sentence, 'is provisional') > 0)
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600002') WHERE availability = 'unavailable') THEN
    RAISE EXCEPTION 'existing current qualifier changed';
  END IF;
  -- The existing stale and failed generations now read as unavailable, never absent.
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600003') WHERE document_id = 'a0d18000-0000-4000-8000-000000600022';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.generation_status IS DISTINCT FROM 'stale' OR q.sentence IS NOT NULL THEN
    RAISE EXCEPTION 'existing stale generation not unavailable: %', to_jsonb(q);
  END IF;
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600004') WHERE document_id = 'a0d18000-0000-4000-8000-000000600032';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.generation_status IS DISTINCT FROM 'failed' OR q.sentence IS NOT NULL THEN
    RAISE EXCEPTION 'existing failed generation not unavailable: %', to_jsonb(q);
  END IF;
  -- Recovery is only through a fresh publication and promotion.
  PERFORM pg_temp.publish_pages('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600022',1,ARRAY['Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.'],'ga-upgrade-v2');
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600003')
      WHERE document_id = 'a0d18000-0000-4000-8000-000000600022' AND availability = 'current')
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600003') WHERE availability = 'unavailable') THEN
    RAISE EXCEPTION 'fresh promotion did not recover the stale amendment';
  END IF;
  RAISE NOTICE 'GOVERNING_AVAILABILITY_UPGRADE=PASS';
END $$;
ROLLBACK;
