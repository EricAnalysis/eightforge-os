-- V1 operator authority integrity (S1): READ-ONLY census of active contract
-- ceiling corrections. Run before releasing S1. It writes nothing.
--
-- S1 serves exactly one current ceiling correction per document across the
-- `nte_amount` and `contract_ceiling` keys and fails closed (Unavailable) when
-- a document has more than one. Any row in the second result set is such a
-- document: report it for owner adjudication. Do not edit or deactivate rows.
\set ON_ERROR_STOP 1
BEGIN READ ONLY;

SELECT field_key, count(*) AS active_corrections, count(DISTINCT document_id) AS documents
  FROM public.document_fact_overrides
 WHERE is_active AND field_key IN ('nte_amount', 'contract_ceiling')
 GROUP BY field_key
 ORDER BY field_key;

SELECT organization_id, document_id,
       count(*) FILTER (WHERE field_key = 'nte_amount') AS nte_amount_active,
       count(*) FILTER (WHERE field_key = 'contract_ceiling') AS contract_ceiling_active,
       array_agg(value_json::text ORDER BY created_at, id) AS active_values,
       array_agg(id ORDER BY created_at, id) AS override_ids
  FROM public.document_fact_overrides
 WHERE is_active AND field_key IN ('nte_amount', 'contract_ceiling')
 GROUP BY organization_id, document_id
HAVING count(*) > 1
 ORDER BY organization_id, document_id;

SELECT count(*) AS ambiguous_documents FROM (
  SELECT document_id FROM public.document_fact_overrides
   WHERE is_active AND field_key IN ('nte_amount', 'contract_ceiling')
   GROUP BY organization_id, document_id HAVING count(*) > 1) x;

ROLLBACK;
