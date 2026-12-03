-- Cross-document ceiling applicability and future-increase notes.
--
-- 1. An eligible governing amendment can change the applicability of the
--    base ceiling without a replacement amount: "The base agreement ceiling
--    of $833,640 is provisional; final compensation will be set in a later
--    signed schedule." A2 is per document, so the base generation stays
--    verified; the application resolver (resolveContractCeilingSource) only
--    knew numeric amendments and fell back to the base. This migration adds a
--    read-only, project-scoped RPC that returns, for each document's current
--    A1 publication (the same selection as read_a2_scoped_project_facts), the
--    sentences that describe a contract ceiling as provisional, estimated or
--    the like. Which document's statement governs is decided only by the
--    existing precedence resolver (directed `amends`, eligibility, rank); this
--    migration decides nothing about authority and changes no verdict.
-- 2. Two source-backed future-increase conditions lost their notice: an
--    anaphoric "Any increase requires a signed written amendment" after a
--    sentence naming the ceiling, and "Any increase to this NTE and its
--    estimated cost must be approved by the Board", where the increase and its
--    condition fall in separate clauses. The note classifier now covers both.
--    Notes are display metadata and never monetary inputs.
--
-- No withholding, revocation, grant, RLS or schema change: no recorded
-- generation can change meaning, so none is revoked.
SET lock_timeout = '10s';

-- ── 1. A sentence that calls a contract ceiling nonbinding ────────────────
-- The single-document reference (this estimated NTE, the stated ceiling is
-- provisional) or the base/original agreement's ceiling, optionally with its
-- amount ("The base agreement ceiling of $833,640 is provisional").
CREATE FUNCTION extraction_authority_private.a2_final_base_ceiling_qualification(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH w AS (
    SELECT '(estimated|estimate|provisional|preliminary|approximate|approximated|tentative|indicative'
        || '|non-?binding|placeholder|projected|anticipated)' AS q,
      '((ceiling|ceilings|cap|nte|maximum)|(not[[:space:]-]+to[[:space:]-]+exceed|nte|maximum|contract)[[:space:]]+'
        || '(amount|sum|price|compensation|limit))' AS head,
      '([[:space:]]+of[[:space:]]+\$[0-9][0-9,]*(\.[0-9]{2})?)?' AS amount,
      '[[:space:]]+(is|are|remains?|shall[[:space:]]+be|will[[:space:]]+be|should[[:space:]]+be[[:space:]]+(treated|regarded)[[:space:]]+as'
        || '|constitutes?)[[:space:]]+((only|merely)[[:space:]]+)?((an?)[[:space:]]+)?' AS verb
  )
  SELECT coalesce(extraction_authority_private.a2_final_nonbinding_ceiling_reference(p_sentence)
    OR p_sentence ~* ('\y(the|this|said)[[:space:]]+(base|original|underlying|existing|prior|initial)[[:space:]]+'
      || '(agreement|contract)(''s)?[[:space:]]+' || w.head || w.amount || w.verb || w.q || '\y')
    OR p_sentence ~* ('\y(the|this|said)[[:space:]]+' || w.head || '[[:space:]]+(in|of|under)[[:space:]]+(the|this|said)[[:space:]]+'
      || '((base|original|underlying|existing|prior|initial)[[:space:]]+)?(agreement|contract)' || w.amount || w.verb || w.q || '\y'), false)
    FROM w
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_base_ceiling_qualification(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. The qualifying sentences of each document's current publication ────
CREATE FUNCTION public.read_contract_ceiling_qualifications(p_organization_id uuid, p_project_id uuid)
RETURNS TABLE (document_id uuid, publication_id uuid, generation_id uuid, page_number integer, sentence text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH current AS (
    -- The scoped project reader's own selection: current publication, primary
    -- source only (a duplicate representation contributes nothing).
    SELECT DISTINCT r.document_id, r.publication_id, r.generation_id
      FROM public.read_a2_scoped_project_facts(p_organization_id, p_project_id) r
     WHERE r.project_status = 'read' AND r.document_id IS NOT NULL AND r.publication_id IS NOT NULL
       AND r.duplicate_of_document_id IS NULL
       -- A current publication with an A2 generation (its source text is A1
       -- evidence whatever the generation's completeness); never a stale,
       -- shadow, failed or uninitialized read.
       AND r.publication_status IN ('complete', 'evidence_qualified_partial', 'pending_evidence_review')
  )
  SELECT c.document_id, c.publication_id, c.generation_id,
         (SELECT (pg.value->>'page_number')::integer
            FROM jsonb_array_elements(p.preferred_payload_snapshot #> '{extraction,evidence_v1,page_text}') pg(value)
           WHERE (pg.value->>'page_number') ~ '^[0-9]+$'
             AND strpos(extraction_authority_private.a2_final_unwrap(pg.value->>'text'), left(s.sentence, 60)) > 0
           ORDER BY (pg.value->>'page_number')::integer LIMIT 1),
         s.sentence
    FROM current c
    JOIN public.document_extraction_publications p ON p.id = c.publication_id
      AND p.document_id = c.document_id AND p.organization_id = p_organization_id
    CROSS JOIN LATERAL extraction_authority_private.a2_final_document_sentences(p.preferred_payload_snapshot)
      WITH ORDINALITY AS s(sentence, ordinal)
   WHERE extraction_authority_private.a2_final_base_ceiling_qualification(s.sentence)
   ORDER BY c.document_id, s.ordinal
$$;
REVOKE ALL ON FUNCTION public.read_contract_ceiling_qualifications(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_contract_ceiling_qualifications(uuid, uuid) TO service_role;
