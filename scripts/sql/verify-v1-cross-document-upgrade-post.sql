-- Cross-document upgrade control (post).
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

DO $$
DECLARE note record;
BEGIN
  -- Nothing recorded changes: candidates, verdicts, generation status, revocations.
  IF EXISTS (SELECT 1 FROM public.crossdoc_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal AND c.fact = e.fact
       AND c.evidence_verdict = e.evidence_verdict AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      LEFT JOIN public.source_output_generations g ON g.id = e.generation_id AND g.status = e.status
      WHERE c.generation_id IS NULL OR g.id IS NULL) THEN
    RAISE EXCEPTION 'recorded history changed';
  END IF;
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations)
     <> (SELECT count(*) FROM public.crossdoc_upgrade_revocations)
     OR EXISTS (SELECT 1 FROM public.crossdoc_upgrade_revocations o LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
       ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'the revocation ledger changed';
  END IF;
  -- A2 is unchanged: the base still verifies on its own source; the decision is precedence's.
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500011') WHERE field_key = 'nte_amount' AND field_value_number = 833640) THEN
    RAISE EXCEPTION 'base verdict changed';
  END IF;
  -- The amendment's existing current publication supplies its qualification.
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500002')
      WHERE document_id = 'a0d17000-0000-4000-8000-000000500012' AND strpos(sentence, 'ceiling of $833,640 is provisional') > 0) THEN
    RAISE EXCEPTION 'existing amendment publication yields no qualification';
  END IF;
  -- The note is read-time presentation: the existing verified generation now shows it.
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500003','a0d17000-0000-4000-8000-000000500013');
  IF note.kind IS DISTINCT FROM 'future_increase' OR strpos(note.condition, 'must be approved by the Board') = 0 THEN
    RAISE EXCEPTION 'existing generation lacks its future-increase note: %', to_jsonb(note);
  END IF;
  RAISE NOTICE 'CROSS_DOCUMENT_UPGRADE=PASS';
END $$;
ROLLBACK;
