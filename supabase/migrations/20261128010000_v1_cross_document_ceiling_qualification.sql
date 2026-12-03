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

-- ── 3. Note classifier: 20261127230000's function, four marked changes ──
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_ceiling_authorization_clauses(
  p_snapshot jsonb, p_ref text
) RETURNS TABLE(kind text, clause text, sentence_ordinal bigint, clause_ordinal bigint)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH exceptions AS MATERIALIZED (
    SELECT sentence FROM extraction_authority_private.a2_ceiling_qualifier_exceptions(p_snapshot) AS e(sentence)
  ), nearby AS MATERIALIZED (
    SELECT sentence FROM extraction_authority_private.a2_final_adjacent_sentences(p_snapshot, p_ref)
  ), parts AS MATERIALIZED (
    SELECT s.ordinal AS sentence_ordinal, part.ord AS clause_ordinal, part.clause,
           strpos(part.clause, substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0
             AND strpos(span.page_text, part.clause) > 0 AS contains_claim,
           -- [20261128010000] "Any increase requires a signed written amendment"
           -- opening a sentence refers to the ceiling only when the sentence
           -- before it names the ceiling or states the claim.
           extraction_authority_private.a2_final_ceiling_reference(part.clause)
             OR (part.ord = 1 AND part.clause ~* ('^[^[:alnum:]]*(any|each|every)[[:space:]]+'
                 || '((further|future|subsequent|later)[[:space:]]+)?(increase|raise|adjustment|amendment|modification)s?'
                 || '[[:space:]]+(requires?|shall|must|will|may|is|are|needs?)\y')
               AND (extraction_authority_private.a2_final_ceiling_reference(coalesce(s.preceding, ''))
                 OR strpos(coalesce(s.preceding, ''), substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0))
             AS ceiling_reference,
           part.ord = 1 AND part.clause ~* ('^[^[:alnum:]]*(any|each|every)[[:space:]]+'
                 || '((further|future|subsequent|later)[[:space:]]+)?(increase|raise|adjustment|amendment|modification)s?'
                 || '[[:space:]]+(requires?|shall|must|will|may|is|are|needs?)\y')
               AND (extraction_authority_private.a2_final_ceiling_reference(coalesce(s.preceding, ''))
                 OR strpos(coalesce(s.preceding, ''), substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0)
             AS anaphoric_change,
           regexp_match(part.clause,
             '^(.*?)(\y(?:only[[:space:]]+(?:after|upon|once|when|if|through)|solely[[:space:]]+(?:after|upon|once|when|if|through)'
             || '|subject[[:space:]]+to|depends?[[:space:]]+on|contingent[[:space:]]+(?:up)?on'
             || '|upon[[:space:]]+receipt[[:space:]]+of|unless|until|before|prior[[:space:]]+to)\y)(.+)$', 'i') AS gate,
           EXISTS (SELECT 1
             FROM nearby a WHERE a.sentence = s.sentence) AS adjacent,
           s.sentence,
           extraction_authority_private.a2_final_conditioned_ceiling(s.sentence) AS named_condition
      FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref) span
      -- [20261128010000] Each sentence with the one before it.
      CROSS JOIN LATERAL (SELECT x.sentence, x.ordinal, lag(x.sentence) OVER (ORDER BY x.ordinal) AS preceding
          FROM extraction_authority_private.a2_final_document_sentences(p_snapshot)
            WITH ORDINALITY AS x(sentence, ordinal)) s
      CROSS JOIN LATERAL extraction_authority_private.a2_final_clauses(s.sentence, false)
        WITH ORDINALITY AS part(clause, ord)
      WHERE span.source_key = 'nte_amount' AND span.page_number > 0 AND span.ce > span.kw
        AND NOT EXISTS (SELECT 1 FROM exceptions e WHERE e.sentence = s.sentence)
        AND part.clause !~* '\y(propos[[:alpha:]]*|request[[:alpha:]]*|draft|would|contemplat[[:alpha:]]*)\y'
  ), scoped AS (
    SELECT *,
      clause ~* '\y(unless|without)[[:space:]]+(((both|all|the)[[:space:]]+)?parties[[:space:]]+agree|mutually[[:space:]]+agreed)\y'
        AND clause ~* '\yin[[:space:]]+writing\y' AS written_agreement,
      -- [20261127120000] The same subject-bound test as the conditioned-
      -- ceiling check: the clause changes the ceiling itself.
      extraction_authority_private.a2_final_ceiling_adjustment(clause)
        -- [20261128010000]
        OR anaphoric_change AS changes_ceiling,
      extraction_authority_private.a2_final_condition_precedent(clause)
        OR clause ~* ('\y(only[[:space:]]+through|with[[:space:]]+the[[:space:]]+prior'
          || '|with[[:space:]]+prior|without)[[:space:]]+[^.;]{0,100}\y(approv[[:alpha:]]*|authoriz[[:alpha:]]*|amendment|addendum|consent|countersign[[:alpha:]]*)\y')
        -- [20261127230000] "must be approved by the Board" limits the increase too.
        OR clause ~* '\y(must|shall|will)[[:space:]]+(first[[:space:]]+)?be[[:space:]]+(approved|authorized|authorised|ratified|executed|signed)\y'
        AS limited_increase,
      -- The gate attaches to overall entitlement under the agreement. A date
      -- for an invoice, a per-delivery payment, or a task-specific release is
      -- administrative and cannot qualify the entire contract ceiling.
      gate[1] ~* '\y(pay|payment|payments|payable|compensation|remuneration|fees?|financial[[:space:]]+obligation)\y'
        AND gate[1] ~* ('\y((under|pursuant[[:space:]]+to|of|for)[[:space:]]+((this|the|said)[[:space:]]+)?(agreement|contract)'
          || '|(agreement|contract|contractual)[[:space:]]+(payment|payments|compensation|fees?))\y')
        AND gate[1] !~* ('\y(each|individual|per|periodic|periodically|installments?|milestones?|invoice|invoices'
          || '|renewal|extension|task|work[ -]order|warranty|insurance|deductible|retainage|penalty|damages)\y')
        AND gate[3] ~* ('\y(award[[:alpha:]]*|appropriat[[:alpha:]]*|authoriz[[:alpha:]]*|authoris[[:alpha:]]*|consent'
          || '|funding|funds|budget[[:space:]]+release|ratif[[:alpha:]]*|approv[[:alpha:]]*'
          || '|execut[[:alpha:]]*|countersign[[:alpha:]]*|sign[[:alpha:]]*)\y')
        AND gate[3] !~* ('\y(invoice|invoices|billing|receipts?|inspection|deliverables?|completion'
          || '|warranty|insurance|deductible|retainage|damages|task|work[ -]order|renewal|extension)\y')
        AND (
          gate[2] !~* '^(before|prior[[:space:]]+to|until|unless)$'
          OR gate[1] ~* ('\y(no|not|never|cannot|neither|prohibit[[:alpha:]]*|barred|forbidden'
            || '|ineligible|ineffective|unenforceable|unavailable|withheld)\y')
        ) AS agreement_entitlement
    FROM parts
  ), classified AS (
    SELECT *,
      CASE
        WHEN (contains_claim AND written_agreement)
          OR (changes_ceiling AND limited_increase
              AND clause ~* '\y(increas[[:alpha:]]*|rais[[:alpha:]]*|exceed[[:alpha:]]*|additional[[:space:]]+funding)\y'
              AND (ceiling_reference OR contains_claim
                OR (adjacent AND clause ~* '\yadditional[[:space:]]+funding\y'
                  AND clause ~* '\y(contractual[[:space:]]+approval|(this|the)[[:space:]]+(agreement|contract))\y')))
          THEN 'future_increase'
        WHEN NOT changes_ceiling AND (
          agreement_entitlement
          OR ((ceiling_reference OR contains_claim)
            AND (extraction_authority_private.a2_final_condition_precedent(clause)
              OR (gate[2] ~* '^upon[[:space:]]+receipt[[:space:]]+of$'
                 AND gate[3] ~* '\y(approval|authorization|authorisation|appropriation|consent|award|funding)\y'))))
          THEN 'authorization_conditional'
      END AS effect
    FROM scoped
  )
  SELECT effect, clause, sentence_ordinal, clause_ordinal FROM classified WHERE effect IS NOT NULL
  UNION ALL
  -- A leading condition can precede the clause naming the ceiling.
  SELECT 'authorization_conditional', min(c.sentence), c.sentence_ordinal, 1
    FROM classified c WHERE c.named_condition
    GROUP BY c.sentence_ordinal HAVING NOT bool_or(c.effect IS NOT NULL)
  UNION ALL
  -- [20261127120000] A leading condition can precede the clause that raises
  -- the ceiling ("Upon a signed amendment, the City may increase the stated
  -- ceiling"); it qualifies the increase, and the sentence is the notice.
  -- [20261128010000] Generalized: the condition can be in any other clause of the
  -- sentence ("Any increase to this NTE and its estimated cost must be
  -- approved by the Board"), as long as every clause that names the ceiling
  -- changes it (so an initial condition on the ceiling never reads as one on
  -- an increase).
  SELECT 'future_increase', min(c.sentence), c.sentence_ordinal, 1
    FROM classified c
   GROUP BY c.sentence_ordinal
  HAVING NOT bool_or(c.effect IS NOT NULL)
     AND bool_or(c.limited_increase)
     AND NOT bool_or(coalesce(c.agreement_entitlement, false))
     AND bool_or(c.changes_ceiling AND c.ceiling_reference
       AND c.clause ~* '\y(increas[[:alpha:]]*|rais[[:alpha:]]*|exceed[[:alpha:]]*|additional[[:space:]]+funding)\y')
     AND NOT bool_or(c.ceiling_reference AND NOT c.changes_ceiling);
$$;

RESET lock_timeout;
