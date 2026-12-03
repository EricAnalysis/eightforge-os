-- Case A upgrade control (see verify-v1-case-a-adjustment-upgrade-pre.sql).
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

-- Checked after 20261127041951 and 20261127120000.
DO $$
DECLARE
  org uuid := 'a0d17000-0000-4000-8000-000000200001';
  award_prj uuid := 'a0d17000-0000-4000-8000-000000200011';
  amend_prj uuid := 'a0d17000-0000-4000-8000-000000200012';
  base_prj uuid := 'a0d17000-0000-4000-8000-000000200013';
  award_doc uuid := 'a0d17000-0000-4000-8000-000000200021';
  amend_doc uuid := 'a0d17000-0000-4000-8000-000000200022';
  note record;
  fresh uuid;
BEGIN
  -- History: every recorded candidate is retained with its recorded verdict.
  IF EXISTS (SELECT 1 FROM public.case_a_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal
       AND c.fact = e.fact AND c.evidence_verdict = e.evidence_verdict
       AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      WHERE c.generation_id IS NULL) THEN
    RAISE EXCEPTION 'recorded candidate history changed';
  END IF;
  -- Case B: revoked by 20261127041951 and still revoked; no numeric authority.
  IF NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_d1_revoked_generations r
      JOIN public.case_a_upgrade_evidence e ON e.generation_id = r.generation_id
      JOIN public.source_output_generations g ON g.id = e.generation_id
      JOIN public.document_extraction_publications p ON p.id = g.publication_id
     WHERE p.document_id = award_doc
       AND r.revoked_by_migration = '20261127041951_v1_conditional_ceiling_authority_integrity') THEN
    RAISE EXCEPTION 'Case B generation is not revoked';
  END IF;
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org, award_prj)
      WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'revoked Case B ceiling regained numeric authority';
  END IF;
  IF EXISTS (SELECT 1 FROM public.read_a2_current_document_facts(org, award_doc)
      WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'revoked Case B ceiling regained current-document authority';
  END IF;
  -- Nothing was revoked by this migration in the fixture, and nothing was
  -- removed from the ledger.
  IF EXISTS (SELECT 1 FROM public.case_a_upgrade_revocations o
      LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = o.generation_id
      WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'a revocation was removed';
  END IF;
  IF EXISTS (SELECT 1 FROM extraction_authority_private.a2_d1_revoked_generations r
      JOIN public.case_a_upgrade_evidence e ON e.generation_id = r.generation_id
     WHERE r.revoked_by_migration = '20261127120000_v1_case_a_future_adjustment_scope') THEN
    RAISE EXCEPTION 'an unaffected generation was revoked by 20261127120000';
  END IF;
  -- Case A: the generation recorded under the earlier rule stays as recorded.
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org, amend_prj)
      WHERE field_key = 'nte_amount' AND fact_scope = 'withheld' AND field_value_number IS NULL) THEN
    RAISE EXCEPTION 'Case A recorded generation was rewritten';
  END IF;
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_presentation(org, amend_prj, amend_doc)
      WHERE kind = 'authorization_conditional') THEN
    RAISE EXCEPTION 'future increase presented as an initial authorization condition';
  END IF;
  -- Unconditioned base: unchanged.
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org, base_prj)
      WHERE field_key = 'nte_amount' AND fact_scope IN ('governing','verified_scoped') AND field_value_number = 348560.75) THEN
    RAISE EXCEPTION 'unconditioned base ceiling changed';
  END IF;
  -- Fresh publication and promotion supply the corrected current evidence.
  fresh := pg_temp.publish_ceiling(org, amend_doc, 1, 124900,
    ARRAY['Contractor compensation under this agreement shall not exceed $124,900.',
      'The parties may increase this NTE only after both parties execute a written amendment.'], 'case-a-upgrade-v2');
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org, amend_prj)
      WHERE field_key = 'nte_amount' AND fact_scope IN ('governing','verified_scoped') AND field_value_number = 124900
        AND generation_id = fresh) THEN
    RAISE EXCEPTION 'fresh Case A promotion did not verify the established ceiling';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation(org, amend_prj, amend_doc);
  IF note.kind IS DISTINCT FROM 'future_increase' OR note.stated_amount IS NOT NULL
     OR strpos(note.condition, 'both parties execute a written amendment') = 0 OR note.amount_page <> 1
     OR note.generation_id IS DISTINCT FROM fresh THEN
    RAISE EXCEPTION 'fresh Case A promotion lacks its sourced future-increase notice: %', to_jsonb(note);
  END IF;
  -- A fresh promotion of the Case B source stays conditional.
  fresh := pg_temp.publish_ceiling(org, award_doc, 1, 57249.35,
    ARRAY['Contractor compensation under this agreement shall not exceed $57,249.35.',
      'The Agency shall incur no obligation to pay compensation under this agreement before the Procurement Committee issues a written award.'],
    'case-a-upgrade-v2');
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org, award_prj)
      WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'fresh Case B promotion gained numeric authority';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation(org, award_prj, award_doc);
  IF note.kind IS DISTINCT FROM 'authorization_conditional' OR note.stated_amount IS DISTINCT FROM 57249.35
     OR strpos(note.condition, 'Procurement Committee') = 0 THEN
    RAISE EXCEPTION 'fresh Case B promotion lost its conditional presentation: %', to_jsonb(note);
  END IF;
  RAISE NOTICE 'CASE_A_UPGRADE=PASS';
END $$;
ROLLBACK;
