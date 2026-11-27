-- Owner-approved invariant (NTE authority, Case A): a condition on a possible
-- future adjustment does not invalidate an independently established current
-- ceiling. An unsatisfied condition on the initial ceiling still withholds it.
--
-- Two forms still lost the established ceiling after 20261127120000:
--
-- 1. Same sentence. "Contractor compensation under this agreement shall not
--    exceed $284,650, but the parties may increase this NTE only after both
--    parties sign a written amendment." a2_nte_role_withholding tested the whole
--    text after the amount (v_long_post) for condition words, so the condition
--    on the later increase withheld the amount (claim_role_unproven). Its
--    20261127120000 exemption covered only the next sentence; a semicolon ends
--    v_long_post, so the semicolon form already passed.
-- 2. Gerund. "Increasing this NTE requires prior written Board approval of the
--    increase." a2_final_ceiling_adjustment recognized modal and intransitive
--    forms only, so a2_final_conditioned_ceiling read the approval of the
--    increase as an approval of the established ceiling
--    (claim_authorization_conditional).
--
-- The correction is clause-scoped. Only a clause whose change verb takes the
-- ceiling itself (the shared a2_final_ceiling_adjustment) and that carries no
-- nonbinding wording is set aside; any other condition after the amount, such
-- as "only after Board approval" on the amount itself, still withholds.
--
-- Withholding verdicts are recorded at promotion. Existing generations are not
-- rewritten; corrected current evidence requires a fresh publication and
-- promotion, and existing revocations stay.
SET lock_timeout = '10s';

-- ── 2. The text after an amount without its later-adjustment clauses ──────
-- Mirrors a2_final_adjustment_confined's nonbinding wording: an adjustment
-- clause that is itself estimated, proposed or nonbinding is kept.
CREATE FUNCTION extraction_authority_private.a2_final_without_adjustments(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(string_agg(c.clause, ' ' ORDER BY c.ord) FILTER (WHERE NOT (
      extraction_authority_private.a2_final_ceiling_adjustment(c.clause)
      AND c.clause !~* ('\y(discussion|working[[:space:]]+assumptions?|assum(ed|ption|ptions)|approximate(ly)?|approx'
        || '|estimates?|estimated|tentative|tbd|possible|potential|proposed|illustrat[a-z]*|hypothetical|placeholder'
        || '|indicative|non-?binding|not[[:space:]]+binding|preliminary|draft|sample|example|provisional|projected'
        || '|anticipated|void|voidable)\y'))), '')
    FROM extraction_authority_private.a2_final_clauses(p_text, false) WITH ORDINALITY AS c(clause, ord)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_without_adjustments(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20261117320400's a2_nte_prospective_change, tested without the sentence's
-- later-adjustment clauses. Used only by the ceiling presentation, which shows
-- a withheld amount's own condition; a proposed or requested amount is still
-- refused because its wording is not an adjustment of the ceiling.
CREATE FUNCTION extraction_authority_private.a2_nte_prospective_change_scoped(p_page text, p_kw integer, p_ce integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT extraction_authority_private.a2_final_without_adjustments(
      extraction_authority_private.a2_nte_long_pre(p_page, p_kw) || substr(p_page, p_kw + 1, p_ce - p_kw)
      || extraction_authority_private.a2_nte_long_post(p_page, p_ce))
    ~* ('\y(propos(ed|es|e|al|als)|request(ed|s)?|draft|would|contemplat(ed|es)'
      || '|(may|might|could)[[:space:]]+(be[[:space:]]+)?(increas|rais|amend|adjust|revis)[a-z]*'
      || '|(has|have)[[:space:]]+not[[:space:]]+(yet[[:space:]]+)?been[[:space:]]+(executed|approved|adopted|signed))\y')
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_prospective_change_scoped(text, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
