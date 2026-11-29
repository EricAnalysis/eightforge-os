-- V1 R-10: READ-ONLY census of legacy fact reviews that carry a value. It
-- writes nothing (BEGIN READ ONLY ... ROLLBACK).
--
-- Owner decision (2026-11-28): a fact review is not a canonical correction.
-- Since R-10 (c1b3acc) no consumer applies a review value: Project Truth never
-- read reviews; the Validator emits no review facts; Ask resolves nothing from
-- a review; the document page shows a corrected review as an unapplied note.
-- So an operator correction that exists ONLY as a legacy review no longer
-- reaches validation. This census lists those rows for owner adjudication.
-- The supported path is to re-enter the value with Correct value (a
-- source-bound correction, document_fact_overrides) on the current source.
-- Do not edit, convert, deactivate or delete anything.
--
-- Before R-10 the strict Validator used the latest current-source review per
-- (document, field), except the ceiling keys under guarded serving. Section 2
-- therefore also shows which rows changed behavior with R-10
-- (was_validator_input).
--
-- Mirrors loadDocumentFactReviews (ordered by reviewed_at desc) and the
-- source-bound filter: current-source reviews first, then the latest per field.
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

-- 2. Latest current-source valued reviews, split by whether a current correction shadows them.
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
         ) AS shadowed_by_correction,
         l.field_key IN ('nte_amount', 'contract_ceiling') AS is_ceiling_key
    FROM r10_latest l
   WHERE l.review_status IN ('corrected', 'confirmed')
     AND l.reviewed_value_json IS NOT NULL
)
SELECT document_type, field_key, review_status, is_ceiling_key,
       NOT is_ceiling_key AS was_validator_input,
       count(*) FILTER (WHERE NOT shadowed_by_correction) AS counted_unshadowed,
       count(*) FILTER (WHERE shadowed_by_correction) AS counted_but_shadowed
  FROM r10_counted
 GROUP BY document_type, field_key, review_status, is_ceiling_key
 ORDER BY document_type, field_key, review_status;

-- 3. Detail: unshadowed reviews (owner adjudication list).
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
         ) AS shadowed_by_correction,
         l.field_key IN ('nte_amount', 'contract_ceiling') AS is_ceiling_key
    FROM r10_latest l
   WHERE l.review_status IN ('corrected', 'confirmed')
     AND l.reviewed_value_json IS NOT NULL
)
SELECT organization_id, project_id, document_id, document_type, document_title, field_key,
       review_status, is_ceiling_key, reviewed_value_json::text AS reviewed_value, reviewed_at, review_id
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
         ) AS shadowed_by_correction,
         l.field_key IN ('nte_amount', 'contract_ceiling') AS is_ceiling_key
    FROM r10_latest l
   WHERE l.review_status IN ('corrected', 'confirmed')
     AND l.reviewed_value_json IS NOT NULL
)
SELECT count(*) FILTER (WHERE NOT shadowed_by_correction) AS counted_unshadowed_total,
       count(*) FILTER (WHERE NOT shadowed_by_correction AND document_type IN ('contract', 'amendment')) AS contract_family_unshadowed,
       count(*) FILTER (WHERE NOT shadowed_by_correction AND is_ceiling_key) AS ceiling_unshadowed,
       count(*) FILTER (WHERE NOT shadowed_by_correction AND NOT is_ceiling_key) AS changed_by_r10_unshadowed,
       count(*) FILTER (WHERE shadowed_by_correction) AS shadowed_total
  FROM r10_counted;

ROLLBACK;
