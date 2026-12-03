-- Owner-approved invariant (NTE authority, Case A, 2026-11-27): a condition
-- governing a potential future adjustment must not invalidate an already
-- established contractual ceiling.
--
-- 20261117320400's conditioned-ceiling check recognized a future change only in
-- its passive, infinitive and nominal forms ("may be increased", "to increase",
-- "an increase in the stated ceiling"). The active form ("The parties may
-- increase this NTE only after both parties execute a written amendment")
-- therefore read as a condition on the established ceiling, and A2 withheld it
-- as claim_authorization_conditional. The note classifier (20261127041951)
-- used a separate, looser test, so the two paths disagreed on the operative
-- subject. Both now use one subject-bound predicate: the clause's change verb
-- takes the ceiling itself as its object or subject.
--
-- A condition on the initial ceiling (Case B) is unchanged, including in a
-- sentence that also describes a later increase: the test is per clause, and a
-- clause that also authorizes the ceiling ("approve or revise the stated
-- ceiling") is not a pure adjustment. A sentence-level exemption applies only
-- when every qualifying clause is a ceiling adjustment and nothing in the
-- sentence is nonbinding or planning language.
--
-- Withholding verdicts are recorded at promotion. Existing generations are not
-- rewritten: a generation withheld under the earlier rule stays as recorded and
-- a revoked generation stays revoked. Corrected current evidence requires a
-- fresh publication and promotion. A verified generation that the shared
-- predicate now finds conditional is revoked (append-only).
SET lock_timeout = '10s';

-- ── 1. Ceiling adjustment (one clause) ─────────────────────────────────────
CREATE FUNCTION extraction_authority_private.a2_final_ceiling_adjustment(p_clause text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH np AS (
    -- The aggregate ceiling as a noun phrase (as a2_final_ceiling_reference),
    -- never a cap or limit on another subject.
    SELECT '(this|that|the|such|said|above|foregoing|stated|its)[[:space:]]+'
      || '(((contract|contractual|agreement|compensation|payment|total|aggregate|overall|stated|foregoing|maximum'
      || '|not[[:space:]-]+to[[:space:]-]+exceed|nte|above)[[:space:]]+){0,3}(ceiling|ceilings|cap|nte|maximum)'
      || '|(not[[:space:]-]+to[[:space:]-]+exceed|nte|maximum|aggregate|stated|ceiling|contract)[[:space:]]+'
      || '(amount|sum|price|compensation|figure|limit))\y'
      || '(?![[:space:]]+(on|for|of|applicable[[:space:]]+to)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
      || '(liabilit|warrant|insur|indemn|damage|deductib|retain|repair|bond|coverage|task))' AS ref
  )
  SELECT coalesce(extraction_authority_private.a2_final_modification(p_clause)
    OR ((
         -- Active: a modal, then a change verb whose object is the ceiling
         -- ("may increase this NTE", "can, by amendment, raise the stated ceiling").
         p_clause ~* ('\y(may|can|could|might|shall|will)[[:space:]]+[^.;]{0,80}?\y'
           || '(increase|raise|amend|adjust|modify|revise|supplement|reduce|decrease)[[:space:]]+' || np.ref)
         -- Intransitive: the ceiling as the subject of the change ("this NTE may increase").
         OR p_clause ~* (np.ref || '[[:space:]]+(may|can|could|might|shall|will)[[:space:]]+(not[[:space:]]+)?'
           || '(only[[:space:]]+)?(increase|rise|change)\y'))
       -- Not a change when the same clause also authorizes or establishes the
       -- ceiling ("the Board will approve or revise the stated ceiling").
       AND p_clause !~* ('\y(approv|authori[sz]|ratif|award|appropriat|fund|establish|confirm|accept|execut)[[:alpha:]]*\y'
           || '[^.;]{0,40}' || np.ref)), false)
    FROM np
$$;

-- ── 2. Ceiling adjustment (a whole sentence) ───────────────────────────────
-- A sentence-level qualification is confined to a future change of the
-- ceiling only when every qualifying clause is such a change and the sentence
-- carries no nonbinding or planning language.
CREATE FUNCTION extraction_authority_private.a2_final_adjustment_confined(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(bool_or(a.adjustment) AND NOT bool_or(NOT a.adjustment AND a.qualifying), false)
     AND coalesce(p_sentence !~* ('\y(discussion|working[[:space:]]+assumptions?|assum(ed|ption|ptions)|approximate(ly)?|approx'
       || '|estimates?|estimated|tentative|tbd|possible|potential|proposed|illustrat[a-z]*|hypothetical|placeholder'
       || '|indicative|non-?binding|not[[:space:]]+binding|preliminary|draft|sample|example|provisional|projected'
       || '|anticipated|void|voidable)\y'), false)
    FROM (SELECT extraction_authority_private.a2_final_ceiling_adjustment(c) AS adjustment,
                 extraction_authority_private.a2_final_qualifies(c)
                   OR extraction_authority_private.a2_final_condition_precedent(c)
                   OR c ~* '\y(only[[:space:]]+if|conditional|conditioned|contingent|pending|null)\y' AS qualifying
            FROM extraction_authority_private.a2_final_clauses(p_sentence, false) AS c) a
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_ceiling_adjustment(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_adjustment_confined(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── 2b. Conditioned ceiling: 20261117320400's function, two marked changes ─
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_conditioned_ceiling(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM extraction_authority_private.a2_final_clauses(p_sentence, false) c
     WHERE extraction_authority_private.a2_final_ceiling_reference(c)
       AND extraction_authority_private.a2_final_condition_precedent(c)
       -- [20261127120000] was a2_final_modification(c)
       AND NOT extraction_authority_private.a2_final_ceiling_adjustment(c))
    -- A leading conditional clause ("If the Council authorizes funds, the
    -- stated ceiling applies") conditions the clause that follows it.
    OR (p_sentence ~* '^[^[:alnum:]]*(if|unless|when|once|after|upon|following|provided)\y'
      AND extraction_authority_private.a2_final_ceiling_reference(p_sentence)
      AND extraction_authority_private.a2_final_condition_precedent(
        (SELECT c FROM extraction_authority_private.a2_final_clauses(p_sentence, false) c LIMIT 1))
      AND NOT extraction_authority_private.a2_final_modification(p_sentence)
      -- [20261127120000] It conditions a clause that names the ceiling
      -- without changing it ("Upon a signed amendment, the City may increase
      -- the stated ceiling" conditions only the increase).
      AND EXISTS (SELECT 1 FROM extraction_authority_private.a2_final_clauses(p_sentence, false) c
        WHERE extraction_authority_private.a2_final_ceiling_reference(c)
          AND NOT extraction_authority_private.a2_final_ceiling_adjustment(c)))
$$;
