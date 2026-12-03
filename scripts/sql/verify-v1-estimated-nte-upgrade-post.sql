-- Estimated/provisional NTE upgrade control (post).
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
DECLARE note record; fresh uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.estimated_nte_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal
       AND c.fact = e.fact AND c.evidence_verdict = e.evidence_verdict
       AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      WHERE c.generation_id IS NULL) THEN
    RAISE EXCEPTION 'recorded candidate history changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.estimated_nte_upgrade_revocations o
      LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
        ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration
      WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'a revocation was removed or reattributed';
  END IF;
  -- Unsupported governing generations are revoked by 20261127230000 and stop serving.
  IF (SELECT count(DISTINCT e.generation_id) FROM public.estimated_nte_upgrade_evidence e
        JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = e.generation_id
       WHERE r.revoked_by_migration = '20261127230000_v1_estimated_nte_applicability'
         AND e.document_id IN ('a0d17000-0000-4000-8000-000000400012', 'a0d17000-0000-4000-8000-000000400022')) <> 2 THEN
    RAISE EXCEPTION 'unsupported estimated/provisional generations were not both revoked';
  END IF;
  IF EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400012') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400022') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400011') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) OR EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400021') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'an unsupported ceiling continues as current';
  END IF;
  -- Independently valid ceilings are preserved and not revoked.
  IF EXISTS (SELECT 1 FROM public.estimated_nte_upgrade_evidence e
      JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = e.generation_id
     WHERE e.document_id IN ('a0d17000-0000-4000-8000-000000400032', 'a0d17000-0000-4000-8000-000000400042')) THEN
    RAISE EXCEPTION 'a valid ceiling generation was revoked';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400032') WHERE field_key = 'nte_amount' AND field_value_number = 348560.75) OR NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400042') WHERE field_key = 'nte_amount' AND field_value_number = 412375) THEN
    RAISE EXCEPTION 'a valid ceiling stopped governing';
  END IF;
  -- Fresh publication of the same estimated source: held, unresolved, with its sentence.
  fresh := pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400012',1,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.','Increasing this estimated NTE requires Board approval.'],'estimated-upgrade-v2');
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400011') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400012') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400011') WHERE field_key = 'nte_amount' AND fact_scope = 'withheld' AND withholding_reason = 'claim_applicability_unresolved') THEN
    RAISE EXCEPTION 'fresh estimated source gained authority or lost its reason';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400011', 'a0d17000-0000-4000-8000-000000400012');
  IF note.kind IS DISTINCT FROM 'applicability_unresolved' OR note.stated_amount IS DISTINCT FROM 833640
     OR note.generation_id IS DISTINCT FROM fresh OR strpos(note.condition, 'Increasing this estimated NTE') = 0 THEN
    RAISE EXCEPTION 'unresolved notice wrong: %', to_jsonb(note);
  END IF;
  -- Supporting documentation resolves it: a clarified source governs after fresh promotion.
  fresh := pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400012',2,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.','Increasing this NTE requires Board approval.'],'estimated-upgrade-v3');
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400012') WHERE field_key = 'nte_amount' AND field_value_number = 833640) THEN
    RAISE EXCEPTION 'clarified source does not govern after fresh promotion';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400011', 'a0d17000-0000-4000-8000-000000400012');
  IF note.kind IS DISTINCT FROM 'future_increase' OR note.generation_id IS DISTINCT FROM fresh THEN
    RAISE EXCEPTION 'clarified source lacks its future-increase notice: %', to_jsonb(note);
  END IF;
  -- A republished provisional source still cannot govern.
  fresh := pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400022',1,833644,ARRAY['Provisional contractor compensation under this agreement shall not exceed $833,644.','Increasing this NTE requires Board approval.'],'estimated-upgrade-v2');
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400021') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400022') WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'republished provisional source gained authority';
  END IF;
  RAISE NOTICE 'ESTIMATED_NTE_UPGRADE=PASS';
END $$;
ROLLBACK;
