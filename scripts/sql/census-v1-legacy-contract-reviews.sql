-- V1 R-10: READ-ONLY census of legacy fact reviews that still carry a value
-- into validation. It writes nothing.
--
-- Since R-9 (dbb7394) the document page records value corrections only as
-- source-bound corrections (document_fact_overrides). Older `corrected` (and
-- valued `confirmed`) reviews remain. The strict Validator still turns the
-- latest such review per (document, field) into a `human_review` fact when it
-- is bound to the document's current source, except on the contract-ceiling
-- keys (skipped under guarded serving). Ask's generic fact retrieval also
-- prefers an accepted review. Governed Project Truth reads only source-bound
-- corrections (no governed Truth module reads document_fact_reviews). A review counted below that is NOT shadowed by an
-- active, current-source correction on the same field is a value the
-- Validator may use while Project Truth does not. Report those rows for owner
-- adjudication; do not edit, convert or deactivate anything.
--
-- Mirrors loadDocumentFactReviews (ordered by reviewed_at desc) and
-- buildFactsByDocumentId: filter to current-source reviews first, then take
-- the latest per field.
\set ON_ERROR_STOP 1
BEGIN READ ONLY;

-- 1. Every valued review, by family and field (context; includes ceiling keys and non-current sources).
SELECT d.document_type, r.field_key, r.review_status,
       count(*) AS reviews,
       count(*) FILTER (WHERE r.reviewed_source_sha256 = d.current_source_sha256) AS bound_to_current_source
  FROM public.document_fact_reviews r
  JOIN public.documents d ON d.id = r.document_id
 WHERE r.reviewed_value_json IS NOT NULL AND d.deleted_at IS NULL
 GROUP BY d.document_type, r.field_key, r.review_status
 ORDER BY d.document_type, r.field_key, r.review_status;

-- 2. Reviews the Validator counts, split by whether a current correction shadows them.
WITH r10_latest AS (
  SELECT DISTINCT ON (r.document_id, r.field_key)
         r.organization_id, d.project_id, r.document_id, d.document_type, d.title AS document_title,
         r.field_key, r.review_status, r.reviewed_value_json, r.reviewed_at, r.id AS review_id
    FROM public.document_fact_reviews r
    JOIN public.documents d ON d.id = r.document_id
   WHERE d.deleted_at IS NULL
     AND r.reviewed_source_sha256 IS NOT NULL
     AND r.reviewed_source_sha256 = d.current_source_sha256
   ORDER BY r.document_id, r.field_key, r.reviewed_at DESC, r.id DESC
), r10_counted AS (
  SELECT l.*,
         EXISTS (
           SELECT 1 FROM public.document_fact_overrides o
             JOIN public.documents d2 ON d2.id = o.document_id
            WHERE o.document_id = l.document_id AND o.field_key = l.field_key AND o.is_active
              AND o.reviewed_source_sha256 IS NOT NULL AND o.reviewed_source_sha256 = d2.current_source_sha256
         ) AS shadowed_by_correction
    FROM r10_latest l
   WHERE l.review_status IN ('corrected', 'confirmed')
     AND l.reviewed_value_json IS NOT NULL
     AND l.field_key NOT IN ('nte_amount', 'contract_ceiling')
)
SELECT document_type, field_key, review_status,
       count(*) FILTER (WHERE NOT shadowed_by_correction) AS counted_unshadowed,
       count(*) FILTER (WHERE shadowed_by_correction) AS counted_but_shadowed
  FROM r10_counted
 GROUP BY document_type, field_key, review_status
 ORDER BY document_type, field_key, review_status;

-- 3. Detail: counted, unshadowed reviews (owner adjudication list).
WITH r10_latest AS (
  SELECT DISTINCT ON (r.document_id, r.field_key)
         r.organization_id, d.project_id, r.document_id, d.document_type, d.title AS document_title,
         r.field_key, r.review_status, r.reviewed_value_json, r.reviewed_at, r.id AS review_id
    FROM public.document_fact_reviews r
    JOIN public.documents d ON d.id = r.document_id
   WHERE d.deleted_at IS NULL
     AND r.reviewed_source_sha256 IS NOT NULL
     AND r.reviewed_source_sha256 = d.current_source_sha256
   ORDER BY r.document_id, r.field_key, r.reviewed_at DESC, r.id DESC
), r10_counted AS (
  SELECT l.*,
         EXISTS (
           SELECT 1 FROM public.document_fact_overrides o
             JOIN public.documents d2 ON d2.id = o.document_id
            WHERE o.document_id = l.document_id AND o.field_key = l.field_key AND o.is_active
              AND o.reviewed_source_sha256 IS NOT NULL AND o.reviewed_source_sha256 = d2.current_source_sha256
         ) AS shadowed_by_correction
    FROM r10_latest l
   WHERE l.review_status IN ('corrected', 'confirmed')
     AND l.reviewed_value_json IS NOT NULL
     AND l.field_key NOT IN ('nte_amount', 'contract_ceiling')
)
SELECT organization_id, project_id, document_id, document_type, document_title, field_key,
       review_status, reviewed_value_json::text AS reviewed_value, reviewed_at, review_id
  FROM r10_counted
 WHERE NOT shadowed_by_correction
 ORDER BY organization_id, project_id, document_id, field_key;

-- 4. Totals.
WITH r10_latest AS (
  SELECT DISTINCT ON (r.document_id, r.field_key)
         r.organization_id, d.project_id, r.document_id, d.document_type, d.title AS document_title,
         r.field_key, r.review_status, r.reviewed_value_json, r.reviewed_at, r.id AS review_id
    FROM public.document_fact_reviews r
    JOIN public.documents d ON d.id = r.document_id
   WHERE d.deleted_at IS NULL
     AND r.reviewed_source_sha256 IS NOT NULL
     AND r.reviewed_source_sha256 = d.current_source_sha256
   ORDER BY r.document_id, r.field_key, r.reviewed_at DESC, r.id DESC
), r10_counted AS (
  SELECT l.*,
         EXISTS (
           SELECT 1 FROM public.document_fact_overrides o
             JOIN public.documents d2 ON d2.id = o.document_id
            WHERE o.document_id = l.document_id AND o.field_key = l.field_key AND o.is_active
              AND o.reviewed_source_sha256 IS NOT NULL AND o.reviewed_source_sha256 = d2.current_source_sha256
         ) AS shadowed_by_correction
    FROM r10_latest l
   WHERE l.review_status IN ('corrected', 'confirmed')
     AND l.reviewed_value_json IS NOT NULL
     AND l.field_key NOT IN ('nte_amount', 'contract_ceiling')
)
SELECT count(*) FILTER (WHERE NOT shadowed_by_correction) AS counted_unshadowed_total,
       count(*) FILTER (WHERE NOT shadowed_by_correction AND document_type IN ('contract', 'amendment')) AS contract_family_unshadowed,
       count(*) FILTER (WHERE shadowed_by_correction) AS shadowed_total
  FROM r10_counted;

ROLLBACK;
