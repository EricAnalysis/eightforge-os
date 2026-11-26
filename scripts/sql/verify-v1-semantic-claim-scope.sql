\set ON_ERROR_STOP 1
BEGIN;

-- These proofs use the original physical offsets, including the historical
-- numeric prefix a pre-fix producer could have emitted for a tolerance.
CREATE FUNCTION pg_temp.scope_assert(
  p_label text, p_pages text[], p_field text, p_quote text, p_capture text,
  p_value jsonb, p_verified boolean
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_pages jsonb;
  v_page integer;
  v_start integer;
  v_capture integer := strpos(p_quote, p_capture) - 1;
  v_path jsonb := jsonb_build_array('extraction', 'evidence_v1', 'structured_fields', p_field);
  v_snapshot jsonb;
  v_fact jsonb;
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
    'field_value_text', NULL, 'field_value_boolean', NULL);
  IF NOT coalesce(extraction_authority_private.a2_claim_span_proves_formal(v_snapshot, v_path, 'scope', v_fact), false) THEN
    RAISE EXCEPTION '%: formal proof is invalid', p_label;
  END IF;
  IF extraction_authority_private.a2_claim_span_proves(v_snapshot, v_path, 'scope', v_fact)
       IS DISTINCT FROM p_verified THEN
    RAISE EXCEPTION '%: expected verified=%, withholding reason %', p_label, p_verified,
      extraction_authority_private.a2_contract_claim_withholding(v_snapshot, v_path, 'scope', v_fact);
  END IF;
  RAISE NOTICE '%=PASS', p_label;
END;
$$;

DO $$
DECLARE
  c constant text := 'Contractor compensation under this agreement shall not exceed $410,000.';
  d constant text := 'Expiration date: September 9, 2030.';
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('DISTANT_FUNDING_CONDITION', ARRAY[c, 'Invoicing and reporting instructions appear in Appendix B.',
      'This cap applies only if the Comptroller certifies availability of funds.'], false),
    ('SOFT_OCR_WRAP_VOTE', ARRAY[c, E'THIS CAP REQUIRES A FAVORABLE\nVOTE OF THE BOARD.'], false),
    ('SOFT_OCR_WRAP_CRLF_VOTE', ARRAY[c, E'THIS CAP REQUIRES A FAVORABLE\r\nVOTE OF THE BOARD.'], false),
    ('SOFT_OCR_WRAP_RENEWAL', ARRAY[c, E'DURING THE RENEWAL PERIOD THE\nCOMPENSATION CAP IS $510,000.'], false),
    ('HARD_OCR_PARAGRAPH_BOUNDARY', ARRAY[c, E'THE AGGREGATE CAP INCLUDES ALL TRAVEL.\n\nTHE WARRANTY LIMIT REQUIRES A FAVORABLE\nVOTE OF THE BOARD.'], true),
    ('UNRELATED_WARRANTY_CONDITION', ARRAY[c, 'This warranty limit applies only if the Comptroller certifies funding.'], true),
    ('UNRELATED_WARRANTY_LIMIT', ARRAY[c, 'The extended warranty liability limit is $45,000 for equipment repairs.'], true),
    ('OPTIONAL_SERVICE_SUBLIMIT', ARRAY[c, 'Optional services are capped at $50,000 and count toward the aggregate compensation ceiling.'], true),
    ('MODIFICATION_MECHANISM', ARRAY[c, 'Any increase to this compensation cap requires Board approval.'], true),
    ('HISTORICAL_TOLERANCE_PREFIX', ARRAY[rtrim(c, '.') || ' ± $8,000.'], false)
  ) AS f(k, pages, verified) LOOP
    PERFORM pg_temp.scope_assert(f.k, f.pages, 'nte_amount', 'not exceed $410,000',
      '410,000', '410000'::jsonb, f.verified);
  END LOOP;
  FOR f IN SELECT * FROM (VALUES
    ('DISTANT_WORKING_ASSUMPTION', ARRAY[d, 'The notice address appears in Section 8.',
      'The expiration date on page 1 is a working assumption for scheduling only.'], false),
    ('EXECUTED_CALENDAR_CONTRACT', ARRAY['EXECUTED AGREEMENT TO IMPLEMENT THE CAPITAL PLANNING CALENDAR' || E'\n' || d], true),
    ('PLANNING_CALENDAR_ONLY', ARRAY['PLANNING CALENDAR ONLY' || E'\n' || d], false),
    ('UNRELATED_PRELIMINARY_DATE', ARRAY[d, 'A preliminary hearing is scheduled in March 2029.'], true),
    ('UNRELATED_WARRANTY_EXPIRATION', ARRAY[d, 'Notices are governed by Section 8.',
      'The warranty expiration date is an estimate for tracking equipment repairs.'], true)
  ) AS f(k, pages, verified) LOOP
    PERFORM pg_temp.scope_assert(f.k, f.pages, 'expiration_date', 'Expiration date: September 9, 2030',
      'September 9, 2030', '"2030-09-09"'::jsonb, f.verified);
  END LOOP;
  PERFORM pg_temp.scope_assert('SAME_DECIMAL_CEILING_RESTATEMENT',
    ARRAY[rtrim(c, '.') || '.75.', 'During renewal the compensation cap remains $410,000.75.'],
    'nte_amount', 'not exceed $410,000.75', '410,000.75', '410000.75'::jsonb, true);
END;
$$;
ROLLBACK;
