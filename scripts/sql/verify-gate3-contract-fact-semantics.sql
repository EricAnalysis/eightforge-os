-- Gate 3 D1: contract-fact semantic authority (20261117190000), through the
-- real A1 publication and A2 promotion. Each case is one page and one located
-- claim span; every negative control first asserts that the span is formally
-- valid (located and replaying), so a withholding is the semantic rule's and
-- never a broken fixture's. Negative quotes are taken from the real documents
-- (docs/audits/gate3-existing-project-cohort-2026-11-18). Rolls back.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable contract-fact semantics test';
CREATE TEMP TABLE ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO ids(k) VALUES ('org');
INSERT INTO public.organizations(id, name) SELECT id, 'contract semantics org' FROM ids WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM ids WHERE k = p $$;
CREATE TEMP TABLE docs (k text PRIMARY KEY, id uuid NOT NULL, generation uuid);

-- One claim: p_pre || p_capture || p_post is the quote, set inside the page
-- text after a lead-in. Family 'ev' = evidence_v1 structured field; 'typed' =
-- the typed contract field (schema_type contract).
CREATE FUNCTION pg_temp.page(p_pre text, p_capture text, p_post text, p_lead text DEFAULT chr(10)) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'AGREEMENT.' || p_lead || p_pre || p_capture || p_post || chr(10) || 'End of section.' $$;
CREATE FUNCTION pg_temp.span_of(p_family text, p_key text, p_transform text, p_pre text, p_capture text, p_post text,
  p_id text DEFAULT 'span-1', p_lead text DEFAULT chr(10)) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id,
    'source_path', CASE p_family WHEN 'ev' THEN jsonb_build_array('extraction','evidence_v1','structured_fields',p_key)
                                 ELSE jsonb_build_array('fields','typed_fields',p_key) END,
    'rule', 'd1.control@1', 'transform', p_transform, 'layer', 'evidence_v1.page_text', 'page', 1,
    'start', length('AGREEMENT.' || p_lead), 'end', length('AGREEMENT.' || p_lead) + length(p_pre || p_capture || p_post),
    'quote', p_pre || p_capture || p_post,
    'capture_start', length(p_pre), 'capture_end', length(p_pre) + length(p_capture)) $$;
CREATE FUNCTION pg_temp.fact(p_family text, p_key text, p_type text, p_value text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('field_key', p_key, 'field_type', p_type,
    'field_value_text', CASE WHEN p_type = 'text' THEN p_value END, 'field_value_number', NULL,
    'field_value_date', CASE WHEN p_type = 'date' THEN p_value END, 'field_value_boolean', NULL,
    'source', CASE p_family WHEN 'ev' THEN 'evidence_v1' ELSE 'heuristic_extraction' END,
    'confidence', CASE p_family WHEN 'ev' THEN 0.85 ELSE 0.7 END, 'data', NULL, 'created_by', NULL) $$;
-- Payload with any number of claims: each element {family,key,transform,pre,capture,post,type,value,id}.
CREATE FUNCTION pg_temp.payload(p_claims jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'fields', jsonb_build_object('typed_fields', jsonb_build_object('schema_type', 'contract')
      || coalesce((SELECT jsonb_object_agg(c->>'key', c->>'value') FROM jsonb_array_elements(p_claims) c
                   WHERE c->>'family' = 'typed'), '{}'::jsonb)),
    'extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
      'parser_version', 'evidence_v1',
      'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'source_method', 'pdf_text',
        'text', (SELECT string_agg(pg_temp.page(c->>'pre', c->>'capture', c->>'post', coalesce(c->>'lead', chr(10))), chr(10) ORDER BY n)
                 FROM jsonb_array_elements(p_claims) WITH ORDINALITY x(c, n)))),
      'structured_fields', coalesce((SELECT jsonb_object_agg(c->>'key', c->>'value') FROM jsonb_array_elements(p_claims) c
                   WHERE c->>'family' = 'ev'), '{}'::jsonb),
      'section_signals', '{}'::jsonb,
      'claim_spans', (SELECT jsonb_agg(pg_temp.span_of(c->>'family', c->>'key', c->>'transform', c->>'pre', c->>'capture',
                        c->>'post', c->>'id', coalesce(c->>'lead', chr(10))) ORDER BY n) FROM jsonb_array_elements(p_claims) WITH ORDINALITY x(c, n))))) $$;
-- The page text of claim n starts after the previous claims' pages: shift its span.
CREATE FUNCTION pg_temp.fix_offsets(p_payload jsonb, p_claims jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v_spans jsonb := '[]'; v_off integer := 0; v_c jsonb; v_span jsonb; v_n integer := 0;
BEGIN
  FOR v_c IN SELECT value FROM jsonb_array_elements(p_claims) LOOP
    v_span := p_payload #> ARRAY['extraction','evidence_v1','claim_spans', v_n::text];
    v_span := v_span || jsonb_build_object('start', (v_span->>'start')::int + v_off, 'end', (v_span->>'end')::int + v_off);
    v_spans := v_spans || jsonb_build_array(v_span);
    v_off := v_off + length(pg_temp.page(v_c->>'pre', v_c->>'capture', v_c->>'post', coalesce(v_c->>'lead', chr(10)))) + 1;
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_set(p_payload, '{extraction,evidence_v1,claim_spans}', v_spans);
END $$;
CREATE FUNCTION pg_temp.claim(p_family text, p_key text, p_transform text, p_pre text, p_capture text, p_post text,
  p_type text, p_value text, p_id text DEFAULT 'span-1') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('family', p_family, 'key', p_key, 'transform', p_transform, 'pre', p_pre,
    'capture', p_capture, 'post', p_post, 'type', p_type, 'value', p_value, 'id', p_id) $$;
CREATE FUNCTION pg_temp.cands(p_claims jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_agg(jsonb_build_object(
    'source_path', CASE c->>'family' WHEN 'ev' THEN jsonb_build_array('extraction','evidence_v1','structured_fields',c->>'key')
                                    ELSE jsonb_build_array('fields','typed_fields',c->>'key') END,
    'evidence_ref', c->>'id', 'fact', pg_temp.fact(c->>'family', c->>'key', c->>'type', c->>'value')) ORDER BY n)
  FROM jsonb_array_elements(p_claims) WITH ORDINALITY x(c, n) $$;
CREATE FUNCTION pg_temp.run(p_key text, p_claims jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
  v_payload jsonb := pg_temp.fix_offsets(pg_temp.payload(p_claims), p_claims);
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'cf/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'cf/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert', v_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'cf:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.id('org'), v_doc, v_p.publication_id,
    'cf:promote:' || p_key, pg_temp.cands(p_claims));
  INSERT INTO docs(k, id, generation) VALUES (p_key, v_doc, v_g.generation_id);
  RETURN v_g;
END $$;
-- verdict:reason of the candidate for field p_key in case p_case.
CREATE FUNCTION pg_temp.verdict(p_case text, p_key text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT c.evidence_verdict || ':' || coalesce(c.withholding_reason, '-')
  FROM public.source_output_generation_candidates c JOIN docs d ON d.generation = c.generation_id
  WHERE d.k = p_case AND c.fact->>'field_key' = p_key $$;
-- The formal (located, replaying) proof of one single-claim case, outside promotion.
CREATE FUNCTION pg_temp.formal(p_claims jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT extraction_authority_private.a2_claim_span_proves_formal(
    pg_temp.fix_offsets(pg_temp.payload(p_claims), p_claims),
    (pg_temp.cands(p_claims))->0->'source_path', p_claims->0->>'id', (pg_temp.cands(p_claims))->0->'fact') $$;
CREATE FUNCTION pg_temp.proves(p_claims jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT extraction_authority_private.a2_claim_span_proves(
    pg_temp.fix_offsets(pg_temp.payload(p_claims), p_claims),
    (pg_temp.cands(p_claims))->0->'source_path', p_claims->0->>'id', (pg_temp.cands(p_claims))->0->'fact') $$;

SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE TEMP TABLE cases (k text PRIMARY KEY, claims jsonb NOT NULL, expected text NOT NULL, control text NOT NULL);
INSERT INTO cases VALUES
  -- Negative controls from the real documents.
  ('tdot_statute', jsonb_build_array(pg_temp.claim('typed', 'effective_date', 'verbatim', '', '12-3-309', '', 'text', '12-3-309')),
    'unsupported:claim_date_invalid', 'N1 TDOT statute citation 12-3-309 is not a contract date'),
  ('tdot_owner', jsonb_build_array(pg_temp.claim('ev', 'owner_name', 'party_name', 'Agency ', 'Billing Address', '', 'text', 'Billing Address')),
    'pending:claim_role_unproven', 'N2 TDOT "Agency Billing Address" is not an owner'),
  ('lee_owner', jsonb_build_array(pg_temp.claim('ev', 'owner_name', 'party_name', 'County ', 'Board Approval Date', '', 'text', 'Board Approval Date')),
    'pending:claim_role_unproven', 'N3 Lee "County Board Approval Date" is not an owner'),
  ('lee_bonding', jsonb_build_array(pg_temp.claim('typed', 'bonding_requirements', 'verbatim', '',
      'Bond" and " Formal Written Protest " must be filed within ten (10) business days', '', 'text',
      'Bond" and " Formal Written Protest " must be filed within ten (10) business days')),
    'pending:claim_obligation_unproven', 'N4 Lee bid-protest clause is not a bonding requirement'),
  ('golden_positional', jsonb_build_array(pg_temp.claim('typed', 'effective_date', 'verbatim', '', 'January 24, 2026', '', 'text', 'January 24, 2026')),
    'pending:claim_role_unproven', 'N5 Golden emergency-declaration date (positional, no label) is not an effective date'),
  ('golden_positional_expiration', jsonb_build_array(pg_temp.claim('typed', 'expiration_date', 'verbatim', '', 'January 24, 2026', '', 'text', 'January 24, 2026')),
    'pending:claim_role_unproven', 'N5b positional expiration date withheld'),
  ('goodlettsville_insurance', jsonb_build_array(pg_temp.claim('typed', 'insurance_requirements', 'verbatim', '',
      'liability or waiving any right established hereunder or by law.', '', 'text',
      'liability or waiving any right established hereunder or by law.')),
    'pending:claim_obligation_unproven', 'N6 Goodlettsville insurance excerpt withheld'),
  -- Ambiguous labels and competing roles.
  ('effective_as_executed', jsonb_build_array(pg_temp.claim('ev', 'executed_date', 'executed_date', 'effective as of ', 'February 9, 2026', '', 'text', 'February 9, 2026')),
    'pending:claim_role_unproven', 'N7 "effective as of" proves an effective date, not an execution date'),
  ('effective_label_for_expiration', jsonb_build_array(pg_temp.claim('typed', 'expiration_date', 'verbatim', 'Effective Date: ', 'June 30, 2026', '', 'text', 'June 30, 2026')),
    'pending:claim_role_unproven', 'N8 an effective-date label does not prove an expiration date'),
  ('labeled_invalid_calendar', jsonb_build_array(pg_temp.claim('typed', 'effective_date', 'verbatim', 'Effective Date: ', 'February 30, 2026', '', 'text', 'February 30, 2026')),
    'unsupported:claim_date_invalid', 'N9 a labelled non-calendar date is invalid'),
  ('contractor_label_as_owner', jsonb_build_array(pg_temp.claim('ev', 'owner_name', 'party_name', 'Contractor: ', 'Acme Debris Removal', '', 'text', 'Acme Debris Removal')),
    'pending:claim_role_unproven', 'N10 a contractor label does not prove an owner'),
  ('between_after_contractor', jsonb_build_array(pg_temp.claim('typed', 'vendor_name', 'contract_party_name',
      'by and between Acme Debris Removal LLC, a Missouri limited liability company ("Contractor"), and ', 'City of Springfield', '', 'text', 'City of Springfield')),
    'pending:claim_role_unproven', 'N11 the party after "and" is not the contractor when the first party is the defined Contractor (Hillsdale)'),
  ('keyword_without_separator', jsonb_build_array(pg_temp.claim('ev', 'contractor_name', 'party_name', 'Company ', 'Acme Debris Removal', '', 'text', 'Acme Debris Removal')),
    'pending:claim_role_unproven', 'N12 an entity word is not a role label'),
  ('supported_obligation_text', jsonb_build_array(pg_temp.claim('typed', 'insurance_requirements', 'verbatim', '',
      'Insurance Requirements. Contractor shall maintain Commercial General Liability', '', 'text',
      'Insurance Requirements. Contractor shall maintain Commercial General Liability')),
    'pending:claim_obligation_unproven', 'P3 no deterministic obligation verifier exists: even a plausible insurance clause stays diagnostic'),
  -- Positive controls: labelled dates and parties still verify.
  ('labeled_executed', jsonb_build_array(pg_temp.claim('ev', 'executed_date', 'executed_date', 'executed on ', 'February 9, 2026', '', 'text', 'February 9, 2026')),
    'verified:-', 'P1a "executed on" proves an execution date'),
  ('labeled_ordinal_executed', jsonb_build_array(pg_temp.claim('ev', 'executed_date', 'executed_date', 'this ', '9th day of February, 2026', '', 'date', '2026-02-09')),
    'verified:-', 'P1b "this 9th day of February, 2026" proves an execution date'),
  ('labeled_expiration', jsonb_build_array(pg_temp.claim('ev', 'expiration_date', 'any_date', 'Expiration Date: ', 'July 25, 2022', '', 'date', '2022-07-25')),
    'verified:-', 'P1c "Expiration Date:" proves an expiration date (Lee)'),
  ('labeled_typed_effective', jsonb_build_array(pg_temp.claim('typed', 'effective_date', 'verbatim', 'Effective Date: ', 'January 24, 2026', '', 'text', 'January 24, 2026')),
    'verified:-', 'P1d "Effective Date:" proves an effective date'),
  ('labeled_owner', jsonb_build_array(pg_temp.claim('ev', 'owner_name', 'party_name', 'Owner: ', 'Williamson County', '', 'text', 'Williamson County')),
    'verified:-', 'P2a "Owner:" proves an owner'),
  ('labeled_contractor', jsonb_build_array(pg_temp.claim('ev', 'contractor_name', 'party_name', 'Contractor: ', 'Acme Debris Removal', '', 'text', 'Acme Debris Removal')),
    'verified:-', 'P2b "Contractor:" proves a contractor'),
  ('defined_contractor', jsonb_build_array(pg_temp.claim('ev', 'contractor_name', 'party_name', 'and ', 'Acme Debris Removal', ' ("Contractor")', 'text', 'Acme Debris Removal')),
    'verified:-', 'P2c a defined ("Contractor") term proves a contractor'),
  ('tdot_between_vendor', jsonb_build_array(pg_temp.claim('typed', 'vendor_name', 'contract_party_name',
      'by and between the State of Tennessee, Department of General Services, Central Procurement Office (“State”) and ',
      'PHILLIPS HEAVY INC', ' ', 'text', 'PHILLIPS HEAVY INC')),
    'verified:-', 'P2d TDOT: the party after "and" where the other party is defined "State" is the contractor'),
  ('golden_between_vendor', jsonb_build_array(pg_temp.claim('typed', 'vendor_name', 'contract_party_name',
      'by and between Williamson County, Tennessee, 1320 West Main St, Franklin, TN 37064 (hereinafter “County”), and ',
      'Aftermath Disaster Recovery, Inc,', ' ', 'text', 'Aftermath Disaster Recovery, Inc')),
    'verified:-', 'P2e Golden: the party after "and" where the other party is defined "County" is the contractor');

-- termination_clause (20261117200000): typed verbatim claims.
CREATE FUNCTION pg_temp.term(p_capture text, p_post text DEFAULT '', p_lead text DEFAULT chr(10)) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.claim('typed', 'termination_clause', 'verbatim', '', p_capture, p_post, 'text', p_capture)
    || jsonb_build_object('lead', p_lead) $$;
INSERT INTO cases VALUES
  ('term_golden_cut', jsonb_build_array(pg_temp.term('Termination for Cause, In the event of any breach of this Contract by Contractor, County may serve written notice to the service provider of its default, setting forth with specificity the natur')),
    'pending:claim_clause_unproven', 'T1 Golden: a 200-character cut (heading closed by a comma, ends mid-word) is not a bounded clause'),
  ('term_tdot_cut', jsonb_build_array(pg_temp.term('Termination for Convenience. The State may terminate this Contract for convenience without cause and for any reason. The State shall give the Contractor at least thirty (30) days written notice before')),
    'pending:claim_clause_unproven', 'T2 TDOT: a real provision cut mid-sentence is withheld'),
  ('term_lee_incidental', jsonb_build_array(pg_temp.term('termination for convenience pursuant to Section XII. The notice period for such termination shall be deemed to commence on the date of issuance of the stop work order.')),
    'pending:claim_clause_unproven', 'T3 Lee: an incidental lowercase mention is not a termination heading'),
  ('term_mid_line', jsonb_build_array(pg_temp.term('Termination for Convenience. The County may terminate this Agreement upon thirty (30) days written notice.', '', ' See also ')),
    'pending:claim_clause_unproven', 'T4 a heading that does not start its own line is not a clause boundary'),
  ('term_trailing', jsonb_build_array(pg_temp.claim('typed', 'termination_clause', 'verbatim', '',
      'Termination for Convenience. The County may terminate this Agreement upon thirty (30) days written notice.', ' Insurance. Contractor shall', 'text',
      'Termination for Convenience. The County may terminate this Agreement upon thirty (30) days written notice.')),
    'pending:claim_clause_unproven', 'T5 a claim whose quote runs on into unrelated text has no proven end boundary'),
  ('term_no_operative', jsonb_build_array(pg_temp.term('Termination: This section is intentionally left blank.')),
    'pending:claim_clause_unproven', 'T6 a heading with no operative termination right is not a provision'),
  ('term_supported', jsonb_build_array(pg_temp.term('Termination for Convenience. The County may terminate this Agreement upon thirty (30) days written notice to the Contractor.')),
    'pending:claim_clause_unproven', 'T7 [20261117210000] a whole, line-started, sentence-bounded provision is still unproven: one span cannot prove applicability, full boundary or no competing provision'),
  ('term_supported_caps', jsonb_build_array(pg_temp.term('RIGHT TO TERMINATE: Either party shall have the right to terminate this Agreement for cause upon ten (10) days written notice.')),
    'pending:claim_clause_unproven', 'T8 [20261117210000] a capitalised "RIGHT TO TERMINATE:" provision is still unproven'),
  -- [20261117210000] Termination: heading, modal verb and punctuation are not proof.
  ('term_unrelated_subject', jsonb_build_array(pg_temp.term('Termination of Utilities. The Contractor shall coordinate with the County before the utility provider may terminate service.')),
    'pending:claim_clause_unproven', 'T9 a termination heading about another subject (utility service)'),
  ('term_quoted_inapplicable', jsonb_build_array(pg_temp.term('Termination for Convenience. As used in the federal regulations quoted in Attachment C, "the Government may terminate this contract".')),
    'pending:claim_clause_unproven', 'T10 quoted language that is not this contract''s provision'),
  ('term_cross_reference', jsonb_build_array(pg_temp.term('Termination. The County may terminate this Agreement as provided in Section XII.')),
    'pending:claim_clause_unproven', 'T11 a cross-reference only; the operative provision is elsewhere'),
  ('term_continues', jsonb_build_array(pg_temp.claim('typed', 'termination_clause', 'verbatim', '',
      'Termination for Cause. The County may terminate this Agreement for cause.', ' Before terminating, the County shall give ten days written notice and an opportunity to cure.', 'text',
      'Termination for Cause. The County may terminate this Agreement for cause.')),
    'pending:claim_clause_unproven', 'T12 the capture ends at a sentence while the provision continues'),
  ('term_negated', jsonb_build_array(pg_temp.term('Termination. The County may not terminate this Agreement during the initial ninety (90) day term.')),
    'pending:claim_clause_unproven', 'T13 a negated right'),
  ('term_condition_omitted', jsonb_build_array(pg_temp.term('Termination for Convenience. The County may terminate this Agreement upon thirty (30) days written notice.')),
    'pending:claim_clause_unproven', 'T14 a material condition (payment for work performed, stated next) omitted from the capture'),
  ('term_next_page', jsonb_build_array(pg_temp.term('Termination for Default. The County may terminate this Agreement if the Contractor fails to perform, provided that the Contractor')),
    'pending:claim_clause_unproven', 'T15 the provision continues on the next page'),
  ('term_conflicting', jsonb_build_array(pg_temp.term('Termination for Convenience. Either party may terminate this Agreement upon sixty (60) days written notice.')),
    'pending:claim_clause_unproven', 'T16 a second, conflicting provision (thirty days elsewhere) is unresolved'),
  -- [20261117210000] Party transforms fail closed.
  ('party_verbatim_labelled', jsonb_build_array(pg_temp.claim('ev', 'owner_name', 'verbatim', 'Owner: ', 'Williamson County', '', 'text', 'Williamson County')),
    'pending:claim_role_unproven', 'P4 a formally valid verbatim party span fails closed, even with a role label'),
  ('party_verbatim_vendor', jsonb_build_array(pg_temp.claim('typed', 'vendor_name', 'verbatim', '', 'Acme Debris Removal', '', 'text', 'Acme Debris Removal')),
    'pending:claim_role_unproven', 'P5 a verbatim vendor span with no role');

DO $$
DECLARE v_case record; v_g record; v_got text; v_n integer := 0;
BEGIN
  FOR v_case IN SELECT * FROM cases ORDER BY k LOOP
    -- Non-vacuous: every case's span is formally valid before the semantic rule.
    IF NOT pg_temp.formal(v_case.claims) THEN
      RAISE EXCEPTION 'fixture % is not a formally valid proof (control would pass for the wrong reason)', v_case.k;
    END IF;
    v_g := pg_temp.run(v_case.k, v_case.claims);
    v_got := pg_temp.verdict(v_case.k, v_case.claims->0->>'key');
    IF v_got IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION '% (%): expected %, got %', v_case.control, v_case.k, v_case.expected, v_got;
    END IF;
    -- The claim-binding trigger's check (a2_claim_span_proves) agrees with the classifier.
    IF pg_temp.proves(v_case.claims) IS DISTINCT FROM (v_case.expected = 'verified:-') THEN
      RAISE EXCEPTION '% (%): binding check disagrees with the classifier', v_case.control, v_case.k;
    END IF;
    IF (v_case.expected = 'verified:-') IS DISTINCT FROM (v_g.generation_status = 'complete') THEN
      RAISE EXCEPTION '% (%): generation status % does not match the verdict', v_case.control, v_case.k, v_g.generation_status;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'CF1_D1_NEGATIVE_AND_POSITIVE_CONTROLS=PASS (% cases incl. 16 termination_clause, each formally valid first)', v_n;
END $$;

-- A withheld D1 field does not hide an independently verified fact: one
-- generation with a labelled execution date and an unproven insurance excerpt
-- is partial; the scoped reader serves the date and withholds the excerpt;
-- the complete-only reader serves nothing.
DO $$
DECLARE v_g record; v_claims jsonb; v_doc uuid; v_served text; v_withheld text;
BEGIN
  v_claims := jsonb_build_array(
    pg_temp.claim('ev', 'executed_date', 'executed_date', 'executed on ', 'February 9, 2026', '', 'text', 'February 9, 2026', 'span-a'),
    pg_temp.claim('typed', 'insurance_requirements', 'verbatim', '', 'liability or waiving any right established hereunder or by law.', '', 'text',
      'liability or waiving any right established hereunder or by law.', 'span-b'));
  v_g := pg_temp.run('mixed', v_claims);
  v_doc := (SELECT id FROM docs WHERE k = 'mixed');
  SELECT string_agg(field_key || '=' || fact_scope, ',' ORDER BY field_key) FILTER (WHERE fact_scope = 'verified_scoped'),
         string_agg(field_key || '=' || withholding_reason, ',' ORDER BY field_key) FILTER (WHERE fact_scope = 'withheld')
    INTO v_served, v_withheld
    FROM public.read_a2_scoped_document_facts(pg_temp.id('org'), v_doc);
  IF v_g.generation_status = 'complete'
     OR v_served IS DISTINCT FROM 'executed_date=verified_scoped'
     OR v_withheld IS DISTINCT FROM 'insurance_requirements=claim_obligation_unproven'
     OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.id('org'), v_doc)
         WHERE publication_status = 'complete' AND field_key IS NOT NULL) <> 0 THEN
    RAISE EXCEPTION 'CF2 mixed generation: status % served % withheld %', v_g.generation_status, v_served, v_withheld;
  END IF;
  RAISE NOTICE 'CF2_VERIFIED_FACT_STILL_SERVED_BESIDE_WITHHELD_D1_FIELD=PASS served=% withheld=%', v_served, v_withheld;
END $$;

-- [20261117210000] Typed PDF form observations: a valid source/page/label/value
-- form observation cannot verify a D1 contract field (classifier), the binding
-- guard refuses a forged verified D1 form row (trigger parity), a labelled
-- claim span for the same field still verifies (no masking), and a non-D1 form
-- field keeps verifying.
CREATE FUNCTION pg_temp.run_form(p_key text, p_fields jsonb, p_cands jsonb, p_spans jsonb DEFAULT '[]', p_page text DEFAULT 'AGREEMENT.')
RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record; v_payload jsonb;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'cf/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'cf/' || p_key);
  v_payload := jsonb_build_object(
    'fields', jsonb_build_object('typed_fields', jsonb_build_object('schema_type', 'contract')
      || (SELECT jsonb_object_agg(f.key, f.value->>'value') FROM jsonb_each(p_fields) f)),
    'extraction', jsonb_build_object(
      'evidence_v1', jsonb_build_object('parser_version', 'evidence_v1',
        'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', p_page, 'source_method', 'pdf_text')),
        'structured_fields', '{}'::jsonb, 'section_signals', '{}'::jsonb, 'claim_spans', p_spans),
      'content_layers_v1', jsonb_build_object('pdf', jsonb_build_object('evidence',
        (SELECT jsonb_agg(jsonb_build_object('id', 'form-' || f.key, 'kind', 'form_field',
            'source_document_id', v_doc::text, 'source_artifact_id', v_art::text, 'weak', false,
            'location', jsonb_build_object('page', 1, 'label', f.value->>'label'), 'value', f.value->>'value'))
         FROM jsonb_each(p_fields) f)))));
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert', v_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'cf:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.id('org'), v_doc, v_p.publication_id,
    'cf:promote:' || p_key, p_cands);
  INSERT INTO docs(k, id, generation) VALUES (p_key, v_doc, v_g.generation_id);
  RETURN v_g;
END $$;
CREATE FUNCTION pg_temp.form_cand(p_key text, p_value text, p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', jsonb_build_array('fields','typed_fields',p_key), 'evidence_ref', p_ref,
    'fact', pg_temp.fact('typed', p_key, 'text', p_value)) $$;

DO $$
DECLARE v_g record; v_case record; v_got text; v_refused boolean; v_err text; v_page text; v_span jsonb; v_q text;
BEGIN
  FOR v_case IN SELECT * FROM (VALUES
    ('form_invalid_date', 'effective_date', 'Effective Date', 'February 30, 2026', 'unsupported:claim_date_invalid'),
    ('form_valid_date', 'effective_date', 'Effective Date', 'February 9, 2026', 'pending:claim_role_unproven'),
    ('form_owner', 'owner_name', 'Owner Name', 'Williamson County', 'pending:claim_role_unproven'),
    ('form_insurance', 'insurance_requirements', 'Insurance Requirements', 'Commercial General Liability', 'pending:claim_obligation_unproven'),
    ('form_bonding', 'bonding_requirements', 'Bonding Requirements', 'Payment and performance bonds', 'pending:claim_obligation_unproven'),
    ('form_termination', 'termination_clause', 'Termination Clause', 'Termination for convenience on 30 days notice', 'pending:claim_clause_unproven'),
    ('form_contract_number', 'contract_number', 'Contract Number', 'SWC 820', 'verified:-')
  ) t(k, field_key, label, value, expected) LOOP
    v_g := pg_temp.run_form(v_case.k,
      jsonb_build_object(v_case.field_key, jsonb_build_object('label', v_case.label, 'value', v_case.value)),
      jsonb_build_array(pg_temp.form_cand(v_case.field_key, v_case.value, 'form-' || v_case.field_key)));
    v_got := pg_temp.verdict(v_case.k, v_case.field_key);
    IF v_got IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'F1 form % (%): expected %, got %', v_case.k, v_case.field_key, v_case.expected, v_got;
    END IF;
    -- Reader parity: the scoped reader never serves a withheld D1 form value.
    IF v_case.expected <> 'verified:-' AND EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts(pg_temp.id('org'),
        (SELECT id FROM docs WHERE k = v_case.k)) WHERE field_key = v_case.field_key AND fact_scope <> 'withheld') THEN
      RAISE EXCEPTION 'F1 form % served by the scoped reader', v_case.k;
    END IF;
  END LOOP;

  -- Trigger parity: a forged verified D1 form candidate (well-formed for the
  -- binding trigger's own form check) is refused by the D1 guard.
  v_refused := false;
  BEGIN
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id, source_path,
        fact, evidence_ref, evidence_verdict, withholding_reason)
      VALUES ((SELECT generation FROM docs WHERE k = 'form_owner'), 9, repeat('f', 64),
        '["fields","typed_fields","owner_name"]', pg_temp.fact('typed', 'owner_name', 'text', 'Williamson County'),
        'form-owner_name', 'verified', NULL);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE || ' ' || SQLERRM;
    v_refused := v_err = '55000 A2 verified contract field lacks D1 semantic authority';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'F2 forged verified D1 form candidate not refused by the D1 guard: %', v_err; END IF;

  -- No masking: the same field with a labelled claim span verifies via the span.
  v_page := 'AGREEMENT.' || chr(10) || 'Effective Date: February 9, 2026.';
  v_q := 'Effective Date: February 9, 2026';
  v_span := jsonb_build_object('id', 'span-eff', 'source_path', '["fields","typed_fields","effective_date"]'::jsonb,
    'rule', 'd1.control@1', 'transform', 'verbatim', 'layer', 'evidence_v1.page_text', 'page', 1,
    'start', strpos(v_page, v_q) - 1, 'end', strpos(v_page, v_q) - 1 + length(v_q), 'quote', v_q,
    'capture_start', length('Effective Date: '), 'capture_end', length(v_q));
  v_g := pg_temp.run_form('form_with_span',
    jsonb_build_object('effective_date', jsonb_build_object('label', 'Effective Date', 'value', 'February 9, 2026')),
    jsonb_build_array(pg_temp.form_cand('effective_date', 'February 9, 2026', 'span-eff')), jsonb_build_array(v_span), v_page);
  IF pg_temp.verdict('form_with_span', 'effective_date') IS DISTINCT FROM 'verified:-' THEN
    RAISE EXCEPTION 'F3 labelled span beside a form observation did not verify: %', pg_temp.verdict('form_with_span', 'effective_date');
  END IF;
  RAISE NOTICE 'CF3_D1_FORMS_WITHHELD_TRIGGER_PARITY_SPAN_NOT_MASKED_NON_D1_FORM_VERIFIES=PASS (7 form cases, forged row refused: %)', v_err;
END $$;
ROLLBACK;
