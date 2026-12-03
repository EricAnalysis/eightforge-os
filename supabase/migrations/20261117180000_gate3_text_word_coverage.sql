-- Gate 3 Word / plain-text documents: P-A coverage for a single-body text.
--
-- Text-like and (flag-gated) Word documents carry their evidence as one
-- logical page (evidence_v1.page_text page 1, source_method 'text' | 'word')
-- and an explicit coverage record,
-- extraction.content_layers_v1.document_text_coverage_v1. Before this, plain
-- text evidence was silently cut to a 12k preview and Word documents had no
-- evidence at all.
--
-- A verified negative (section signals) may now rest on such a record, but
-- only when it is complete AND agrees exactly with the stored evidence:
--   * the record says complete, one page, and a known parser / method pair
--     (utf8_text_v1 + text, word_extractor_v1 + word);
--   * there is no PDF layer (a PDF keeps the per-page rule of 20261117160000);
--   * evidence_v1.page_text is exactly page 1, with that source method,
--     located, non-blank, and exactly the recorded number of characters.
-- A truncated or lossily decoded text, or a Word document with content
-- outside its body (headers, notes, text boxes, embedded media, or any legacy
-- .doc), is recorded as incomplete by the extractor and so stays
-- claim_negative_coverage_incomplete. The existing PDF rule is kept by
-- renaming it; no table, constraint or reader change.
SET lock_timeout = '10s';

ALTER FUNCTION extraction_authority_private.a2_signal_coverage_complete(jsonb)
  RENAME TO a2_signal_coverage_complete_pdf;

CREATE FUNCTION extraction_authority_private.a2_signal_coverage_complete_text(p_snapshot jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce((
    SELECT r ->> 'complete' = 'true'
      AND r ->> 'page_count' = '1'
      AND ((r ->> 'parser' = 'utf8_text_v1' AND r ->> 'source_method' = 'text')
        OR (r ->> 'parser' = 'word_extractor_v1' AND r ->> 'source_method' = 'word'))
      AND (r ->> 'characters') ~ '^[1-9][0-9]{0,8}$'
      AND p_snapshot #> '{extraction,content_layers_v1,pdf}' IS NULL
      AND jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') = 'array'
      AND jsonb_array_length(p_snapshot #> '{extraction,evidence_v1,page_text}') = 1
      AND p_snapshot #>> '{extraction,evidence_v1,page_text,0,page_number}' = '1'
      AND p_snapshot #>> '{extraction,evidence_v1,page_text,0,source_method}' = r ->> 'source_method'
      AND p_snapshot #>> '{extraction,evidence_v1,page_text,0,physical_page_mapping_origin}' IS DISTINCT FROM 'synthetic_unlocated'
      AND jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text,0,text}') = 'string'
      AND p_snapshot #>> '{extraction,evidence_v1,page_text,0,text}' ~ '[[:alpha:]]{2}'
      AND char_length(p_snapshot #>> '{extraction,evidence_v1,page_text,0,text}') = (r ->> 'characters')::integer
    FROM (SELECT p_snapshot #> '{extraction,content_layers_v1,document_text_coverage_v1}' AS r) x
    WHERE jsonb_typeof(x.r) = 'object'), false)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_signal_coverage_complete_text(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION extraction_authority_private.a2_signal_coverage_complete(p_snapshot jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p_snapshot #> '{extraction,content_layers_v1,document_text_coverage_v1}' IS NOT NULL
      THEN extraction_authority_private.a2_signal_coverage_complete_text(p_snapshot)
    ELSE extraction_authority_private.a2_signal_coverage_complete_pdf(p_snapshot) END
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_signal_coverage_complete(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
