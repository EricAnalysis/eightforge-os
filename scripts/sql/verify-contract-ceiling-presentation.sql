-- Disposable regression. Exercises publication, promotion, guarded reads and
-- the read-only presentation with independent source texts.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
SET mode = 'authoritative', reason = 'disposable ceiling presentation regression';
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
DECLARE
  org uuid := gen_random_uuid();
  project uuid := gen_random_uuid();
  unrelated_project uuid := gen_random_uuid();
  foreign_org uuid := gen_random_uuid();
  doc uuid;
  gen uuid;
  next_gen uuid;
  note record;
  row record;
  c record;
  saved_candidate jsonb;
  candidate_after jsonb;
BEGIN
  INSERT INTO public.organizations(id, name) VALUES (org, 'Ceiling fixtures'), (foreign_org, 'Foreign');
  INSERT INTO public.projects(id, organization_id, name) VALUES
    (project, org, 'Regression'), (unrelated_project, org, 'Other project');
  FOR c IN SELECT * FROM (VALUES
    ('board approval', 235750::numeric, 'Contractor compensation under the agreement shall not exceed $235,750.',
      'The contractor may bill up to the stated ceiling only after the Board authorizes the contract by roll-call vote.',
      'authorization_conditional', 'Board authorizes'),
    ('funding appropriation', 69750.25, 'Contractor compensation under this agreement shall not exceed $69,750.25.',
      'No obligation to pay the contractor up to the stated ceiling arises unless the County appropriates funds for this agreement.',
      'authorization_conditional', 'County appropriates'),
    ('future funding', 182500, 'Contractor compensation under this agreement shall not exceed $182,500.',
      'The stated ceiling may be increased by the parties, subject to the appropriation of additional funds by the City Council.',
      'future_increase', 'City Council'),
    ('future amendment', 150000, 'Contractor compensation under this agreement shall not exceed $150,000.',
      'Any increase in the stated ceiling requires a written amendment executed by both parties.',
      'future_increase', 'written amendment'),
    ('inline approval', 283000,
      'The contractor compensation under this agreement shall not exceed $283,000, subject to Board approval.',
      '', 'authorization_conditional', 'subject to Board approval'),
    ('inline written increase', 150333,
      'Contractor compensation under this agreement shall not exceed $150,333 unless both parties agree in writing.',
      '', 'future_increase', 'both parties agree in writing'),
    ('additional contractual funding', 273000, 'Contractor compensation under this agreement shall not exceed $273,000.',
      'Additional funding may be authorized subject to the applicable contractual approval requirements.',
      'future_increase', 'contractual approval'),
    ('draft with a condition', 495000,
      'DRAFT PROPOSED AMENDMENT FOR DISCUSSION ONLY' || E'\n' ||
        'Contractor compensation under the agreement shall not exceed $495,000.',
      'The stated ceiling applies only after the Board approves funding.', null, null),
    ('signed amendment', 480000,
      'AMENDMENT NO. 1' || E'\n' || 'The parties executed this Amendment on March 3, 2026. Contractor compensation under the agreement shall not exceed $480,000.',
      '', null, null),
    ('proposed increase', 410000, 'Contractor compensation under this agreement shall not exceed $410,000.',
      'The City has proposed to increase the not-to-exceed amount to $480,000; no amendment has been executed.',
      null, null),
    ('unrelated warranty', 505000, 'Contractor compensation under this agreement shall not exceed $505,000.',
      'During the renewal term the warranty liability limit is $45,000, and the aggregate compensation ceiling remains $505,000.',
      null, null),
    ('unresolved term', 56000, 'Contractor compensation under this agreement for the initial term shall not exceed $56,000.',
      'The contractor may bill up to the stated ceiling only after the Board approves the agreement.',
      null, null)
  ) fixture(name, amount, amount_text, condition_text, kind, condition_fragment) LOOP
    doc := gen_random_uuid();
    INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
      VALUES (doc, org, project, c.name, 'ceiling/' || doc, 'contract');
    gen := pg_temp.publish_ceiling(org, doc, 0, c.amount, ARRAY[c.amount_text, c.condition_text], 'v1');
    SELECT * INTO note FROM public.read_contract_ceiling_presentation(org, project, doc);
    SELECT * INTO row FROM public.read_a2_scoped_project_facts(org, project)
      WHERE document_id = doc AND field_key = 'nte_amount';

    IF note.kind IS DISTINCT FROM c.kind OR (c.kind IS NOT NULL AND (
      note.amount_page <> 1 OR note.generation_id IS DISTINCT FROM gen OR strpos(note.condition, c.condition_fragment) = 0
      OR note.stated_amount IS DISTINCT FROM (CASE WHEN c.kind = 'authorization_conditional' THEN c.amount END)
    )) THEN
      RAISE EXCEPTION 'Unexpected display for %: %, fact status %, reason %', c.name, note, row.fact_scope, row.withholding_reason;
    END IF;
    IF c.kind = 'authorization_conditional' OR c.name IN ('unresolved term', 'draft with a condition') THEN
      IF row.fact_scope IS DISTINCT FROM 'withheld' OR row.field_value_number IS NOT NULL OR row.data IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts(org, doc) r WHERE r.field_key = 'nte_amount') THEN
        RAISE EXCEPTION 'Held amount entered authority for %', c.name;
      END IF;
    ELSIF row.fact_scope IS DISTINCT FROM 'governing' OR row.field_value_number IS DISTINCT FROM c.amount THEN
      RAISE EXCEPTION 'Verified amount lost for %: %', c.name, row;
    END IF;
    IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_presentation(org, unrelated_project, doc))
      OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_presentation(foreign_org, project, doc)) THEN
      RAISE EXCEPTION 'Mismatched project or organization returned evidence';
    END IF;

    IF c.name = 'board approval' THEN
      SELECT x.fact INTO saved_candidate FROM public.source_output_generation_candidates x WHERE x.generation_id = gen;
      INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
        VALUES (gen, ARRAY['nte_amount'], 'ceiling-presentation-regression');
      IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_presentation(org, project, doc)) THEN
        RAISE EXCEPTION 'Revoked generation still presented';
      END IF;
      next_gen := pg_temp.publish_ceiling(org, doc, 1, 315000,
        ARRAY['Contractor compensation under the agreement shall not exceed $315,000.',
          'The stated ceiling applies only after the Comptroller certifies this obligation.'], 'v2');
      SELECT * INTO note FROM public.read_contract_ceiling_presentation(org, project, doc);
      SELECT x.fact INTO candidate_after FROM public.source_output_generation_candidates x WHERE x.generation_id = gen;
      SELECT * INTO row FROM public.read_a2_scoped_project_facts(org, project)
        WHERE document_id = doc AND field_key = 'nte_amount';
      IF note.stated_amount IS DISTINCT FROM 315000 OR note.generation_id IS DISTINCT FROM next_gen
        OR note.condition NOT LIKE '%Comptroller%' OR candidate_after IS DISTINCT FROM saved_candidate THEN
        RAISE EXCEPTION 'Replacement source did not supersede display or altered history: %, % / %', note, row.fact_scope, row.withholding_reason;
      END IF;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.read_contract_ceiling_presentation(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.read_contract_ceiling_presentation(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Presentation escaped the existing service reader boundary';
  END IF;
  RAISE NOTICE 'CONTRACT_CEILING_PRESENTATION=PASS (12 source cases plus lifecycle and scope)';
END $$;
ROLLBACK;
