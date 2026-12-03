-- Gate 3, founder policy P-D (2026-11-16): document type and mention
-- signals are diagnostic unless they drive decisions. No reader consumes the
-- classified document type, the has_*_mentions flags, or the keyword-mention
-- typed fields as facts, so they are not canonical A2 fact candidates: they
-- stay in the published blob and the legacy rows, are never served from A2,
-- and never block a complete generation. Mirrors isA2DiagnosticSourcePath
-- (lib/server/extractionNormalizer.ts). No table or constraint changes.
SET lock_timeout = '10s';

CREATE FUNCTION extraction_authority_private.a2_is_diagnostic_path(p_path jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_path IN (
    '["fields","detected_document_type"]'::jsonb,
    '["extraction","detected_document_type"]'::jsonb,
    '["fields","rate_mentions"]'::jsonb,
    '["fields","compliance_mentions"]'::jsonb,
    '["fields","typed_fields","material_types"]'::jsonb,
    '["fields","typed_fields","fema_reference"]'::jsonb,
    '["fields","typed_fields","report_type"]'::jsonb,
    '["fields","typed_fields","compliance_status"]'::jsonb)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_is_diagnostic_path(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_expected_paths(p_payload jsonb)
RETURNS TABLE(path jsonb) LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT e.path FROM (
    SELECT jsonb_build_array('fields','typed_fields', f.key)
    FROM jsonb_each(CASE WHEN jsonb_typeof(p_payload #> '{fields,typed_fields}') = 'object'
      THEN p_payload #> '{fields,typed_fields}' ELSE '{}'::jsonb END) f
    WHERE f.key <> 'schema_type' AND (jsonb_typeof(f.value) IN ('string','number','boolean')
       OR (jsonb_typeof(f.value) = 'array' AND jsonb_array_length(f.value) > 0
         AND jsonb_typeof(f.value->0) IN ('string','number')))
    UNION ALL
    SELECT jsonb_build_array('extraction','evidence_v1', t.family, f.key)
    FROM (VALUES ('structured_fields'),('section_signals')) t(family)
    CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(p_payload #> ARRAY['extraction','evidence_v1',t.family]) = 'object'
      THEN p_payload #> ARRAY['extraction','evidence_v1',t.family] ELSE '{}'::jsonb END) f
    WHERE jsonb_typeof(f.value) IN ('string','number','boolean')
       OR (jsonb_typeof(f.value) = 'array' AND jsonb_array_length(f.value) > 0
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.value) AS x(value)
           WHERE jsonb_typeof(x.value) IN ('string','number') AND x.value #>> '{}' <> ''))
    UNION ALL
    SELECT CASE WHEN nullif(p_payload #>> '{fields,detected_document_type}','') IS NOT NULL
      THEN '["fields","detected_document_type"]'::jsonb
      ELSE '["extraction","detected_document_type"]'::jsonb END
    WHERE coalesce(nullif(p_payload #>> '{fields,detected_document_type}',''),
                   nullif(p_payload #>> '{extraction,detected_document_type}','')) IS NOT NULL
    UNION ALL
    SELECT jsonb_build_array('fields', t.family)
    FROM (VALUES ('rate_mentions'),('compliance_mentions')) t(family)
    WHERE CASE WHEN jsonb_typeof(p_payload #> ARRAY['fields',t.family]) = 'array'
      THEN jsonb_array_length(p_payload #> ARRAY['fields',t.family]) > 0
      ELSE false END
  ) e(path)
  WHERE NOT extraction_authority_private.a2_is_diagnostic_path(e.path);
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_expected_paths(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
