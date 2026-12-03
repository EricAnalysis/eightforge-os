-- Case A clause-scope upgrade control (post).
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
  IF EXISTS (SELECT 1 FROM public.case_a_clause_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal
       AND c.fact = e.fact AND c.evidence_verdict = e.evidence_verdict
       AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      WHERE c.generation_id IS NULL) THEN
    RAISE EXCEPTION 'recorded candidate history changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.case_a_clause_upgrade_revocations o
      LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
        ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration
      WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'a revocation was removed or reattributed';
  END IF;
  IF EXISTS (SELECT 1 FROM extraction_authority_private.a2_d1_revoked_generations r
      JOIN public.case_a_clause_upgrade_evidence e ON e.generation_id = r.generation_id) THEN
    RAISE EXCEPTION 'a fixture generation was revoked';
  END IF;
  -- Recorded generations stay as recorded: nothing is served without fresh promotion.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['a0d17000-0000-4000-8000-000000300011','a0d17000-0000-4000-8000-000000300012','a0d17000-0000-4000-8000-000000300013']::uuid[]) prj
      CROSS JOIN LATERAL public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000300001', prj) f
      WHERE f.field_key = 'nte_amount' AND f.field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'a recorded withheld generation regained authority';
  END IF;
  -- Fresh publication and promotion supply corrected current evidence.
  fresh := pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000300001','a0d17000-0000-4000-8000-000000300021',1,284650,ARRAY['Contractor compensation under this agreement shall not exceed $284,650, but the parties may increase this NTE only after both parties sign a written amendment.'],'clause-upgrade-v2');
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000300001', 'a0d17000-0000-4000-8000-000000300021')
      WHERE field_key = 'nte_amount' AND field_value_number = 284650) THEN
    RAISE EXCEPTION 'fresh same-sentence promotion does not govern';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('a0d17000-0000-4000-8000-000000300001', 'a0d17000-0000-4000-8000-000000300011', 'a0d17000-0000-4000-8000-000000300021');
  IF note.kind IS DISTINCT FROM 'future_increase' OR note.generation_id IS DISTINCT FROM fresh
     OR strpos(note.condition, 'both parties sign a written amendment') = 0 THEN
    RAISE EXCEPTION 'same-sentence notice missing: %', to_jsonb(note);
  END IF;
  fresh := pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000300001','a0d17000-0000-4000-8000-000000300022',1,364580,ARRAY['Contractor compensation under this agreement shall not exceed $364,580.','Increasing this NTE requires prior written Board approval of the increase.'],'clause-upgrade-v2');
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000300001', 'a0d17000-0000-4000-8000-000000300022')
      WHERE field_key = 'nte_amount' AND field_value_number = 364580) THEN
    RAISE EXCEPTION 'fresh gerund promotion does not govern';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('a0d17000-0000-4000-8000-000000300001', 'a0d17000-0000-4000-8000-000000300012', 'a0d17000-0000-4000-8000-000000300022');
  IF note.kind IS DISTINCT FROM 'future_increase' OR note.stated_amount IS NOT NULL
     OR note.generation_id IS DISTINCT FROM fresh
     OR strpos(note.condition, 'Increasing this NTE requires prior written Board approval') = 0 THEN
    RAISE EXCEPTION 'gerund notice wrong: %', to_jsonb(note);
  END IF;
  -- A republished Case B source still cannot govern.
  fresh := pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000300001','a0d17000-0000-4000-8000-000000300023',1,57249.35,ARRAY['Contractor compensation under this agreement shall not exceed $57,249.35.','The Agency shall incur no obligation to pay compensation under this agreement before the Procurement Committee issues a written award.'],'clause-upgrade-v2');
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a0d17000-0000-4000-8000-000000300001', 'a0d17000-0000-4000-8000-000000300013')
      WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000300001', 'a0d17000-0000-4000-8000-000000300023')
      WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'republished Case B gained authority';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('a0d17000-0000-4000-8000-000000300001', 'a0d17000-0000-4000-8000-000000300013', 'a0d17000-0000-4000-8000-000000300023');
  IF note.kind IS DISTINCT FROM 'authorization_conditional' OR note.stated_amount IS DISTINCT FROM 57249.35 THEN
    RAISE EXCEPTION 'republished Case B lost its conditional presentation: %', to_jsonb(note);
  END IF;
  RAISE NOTICE 'CASE_A_CLAUSE_UPGRADE=PASS';
END $$;
ROLLBACK;
