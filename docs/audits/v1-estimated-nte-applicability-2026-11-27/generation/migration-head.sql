-- Owner-approved invariant (NTE authority, estimated and provisional
-- descriptions): an estimated or provisional description affects contractual
-- authority only when the source establishes that it qualifies the operative
-- monetary claim. A fixed NTE does not become unavailable because unrelated
-- costs, quantities or future adjustments are described as estimated; an
-- estimate does not become an enforceable ceiling because it has an amount.
--
-- Two defects on 20261127180000:
--
-- 1. "Provisional contractor compensation under this agreement shall not
--    exceed $833,644." verified. a2_nte_role_withholding lists nonbinding
--    words before the amount (proposed, tentative, estimated, …) but not
--    provisional, so a provisional amount could govern once complete.
-- 2. Page 1 "shall not exceed $833,640", page 2 "Increasing this estimated NTE
--    requires Board approval." verified with no notice. "Estimated" modifies
--    "this NTE", the page-1 ceiling itself: the source both fixes and
--    estimates the same amount and nothing resolves which governs. No rule
--    held that conflict; the adjustment rule missed it because its ceiling
--    noun phrase does not allow "estimated".
--
-- Corrections, all clause- and subject-bound:
-- * provisional/indicative/nonbinding/preliminary qualifying the compensation
--   noun before the amount withholds it like "estimated" (role rule);
-- * another sentence that calls the established ceiling itself estimated,
--   provisional, approximate or the like, attributively ("this estimated
--   NTE") or predicatively ("the stated ceiling is provisional"), makes its
--   applicability unresolved: claim_applicability_unresolved. The amount and
--   the exact sentence stay available as an "applicability unresolved"
--   notice; governing authority is held. "An estimated increase in this NTE",
--   "estimated project costs" and "estimated quantities" do not qualify the
--   ceiling and change nothing.
--
-- Withholding verdicts are recorded at promotion. Existing generations are not
-- rewritten. A verified ceiling generation that the corrected rule now holds
-- is revoked (append-only), so it stops serving as current; a fresh,
-- supported publication and promotion is then required.
SET lock_timeout = '10s';

-- ── 1. A sentence that describes the ceiling itself as nonbinding ─────────
CREATE FUNCTION extraction_authority_private.a2_final_nonbinding_ceiling_reference(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH w AS (
    SELECT '(estimated|estimate|provisional|preliminary|approximate|approximated|tentative|indicative'
        || '|non-?binding|placeholder|projected|anticipated)' AS q,
      '(this|that|the|such|said|above|foregoing|stated|its)' AS det,
      '((contract|contractual|agreement|compensation|total|aggregate|overall|stated|foregoing|above|maximum'
        || '|not[[:space:]-]+to[[:space:]-]+exceed|nte)[[:space:]]+){0,2}' AS mods,
      '((ceiling|ceilings|cap|nte|maximum)|(not[[:space:]-]+to[[:space:]-]+exceed|nte|maximum|aggregate|stated|ceiling|contract)'
        || '[[:space:]]+(amount|sum|price|compensation|figure|limit))\y'
        || '(?![[:space:]]+(on|for|of|applicable[[:space:]]+to)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
        || '(liabilit|warrant|insur|indemn|damage|deductib|retain|repair|bond|coverage|task))' AS head
  )
  SELECT coalesce(
    -- Attributive: "this estimated NTE", "the stated provisional ceiling".
    p_sentence ~* ('\y' || w.det || '[[:space:]]+' || w.mods || w.q || '[[:space:]]+' || w.mods || w.head)
    -- Predicative: "the stated ceiling is (only) an estimate", "this NTE remains
    -- provisional", "the ceiling stated above is provisional".
    OR p_sentence ~* ('\y' || w.det || '[[:space:]]+' || w.mods || w.head
      || '([[:space:]]+(stated|set[[:space:]]+forth|shown|specified)([[:space:]]+(above|below|herein))?)?'
      || '[[:space:]]+(is|are|remains?|shall[[:space:]]+be|will[[:space:]]+be|should[[:space:]]+be[[:space:]]+(treated|regarded)[[:space:]]+as'
      || '|constitutes?)[[:space:]]+((only|merely)[[:space:]]+)?((an?)[[:space:]]+)?' || w.q || '\y'), false)
    FROM w
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_nonbinding_ceiling_reference(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- A sentence that only denies that the ceiling is nonbinding ("The stated
-- ceiling is not an estimate." / "… and is binding"). Anchored to the whole
-- sentence so a denial never hides another qualification in it.
CREATE FUNCTION extraction_authority_private.a2_final_ceiling_binding_affirmation(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(btrim(p_sentence) ~* ('^(this|that|the|such|said|above|foregoing|stated|its)[[:space:]]+'
      || '((contract|contractual|agreement|compensation|total|aggregate|overall|stated|foregoing|above|maximum'
      || '|not[[:space:]-]+to[[:space:]-]+exceed|nte)[[:space:]]+){0,2}'
      || '((ceiling|cap|nte|maximum)|(nte|maximum|stated|ceiling|contract)[[:space:]]+(amount|sum|price|limit))'
      || '([[:space:]]+(stated|set[[:space:]]+forth|shown|specified)([[:space:]]+(above|below|herein))?)?'
      || '[[:space:]]+(is|are|remains?)[[:space:]]+not[[:space:]]+((an?)[[:space:]]+)?'
      || '(estimate|estimated|provisional|preliminary|approximate|tentative|indicative)'
      || '([[:space:]]+(and|but)[[:space:]]+(is|remains?)[[:space:]]+(binding|fixed|firm|final))?[.!]?$'), false)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_ceiling_binding_affirmation(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- The text with the phrases that name the scope being compensated removed
-- ("for preliminary engineering services", "of estimated quantities"), so a
-- qualifier of the work is not read as a qualifier of the compensation.
CREATE FUNCTION extraction_authority_private.a2_final_without_scope_phrases(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT regexp_replace(coalesce(p_text, ''),
    '\y(for|of)[[:space:]]+((the|all|any|such)[[:space:]]+)?([[:alpha:]-]+[[:space:]]+){0,4}?'
    || '(services|work|design|engineering|construction|tasks?|phases?|studies|study|quantities|materials?|costs)\y',
    ' ', 'gi')
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_without_scope_phrases(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. The sentences that make the established ceiling unresolved ─────────
-- Other sentences of the document only: the claim's own sentence is the role
-- rule's (an "estimated NTE shall not exceed …" is nonbinding, not in conflict).
CREATE FUNCTION extraction_authority_private.a2_ceiling_unresolved_sentences(p_snapshot jsonb, p_ref text)
RETURNS TABLE(sentence text, sentence_ordinal bigint) LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT s.sentence, s.ordinal
    FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref) span
    CROSS JOIN LATERAL extraction_authority_private.a2_final_document_sentences(p_snapshot)
      WITH ORDINALITY AS s(sentence, ordinal)
   WHERE span.source_key = 'nte_amount' AND span.page_number > 0 AND span.ce > span.kw
     AND strpos(s.sentence, substr(span.page_text, span.kw + 1, span.ce - span.kw)) = 0
     AND NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_ceiling_qualifier_exceptions(p_snapshot) e(x)
       WHERE e.x = s.sentence)
     AND extraction_authority_private.a2_final_nonbinding_ceiling_reference(s.sentence)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_ceiling_unresolved_sentences(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
