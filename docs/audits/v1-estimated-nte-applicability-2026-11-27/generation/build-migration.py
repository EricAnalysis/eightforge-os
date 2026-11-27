"""Builds migration 20261127230000. Re-created functions are copied verbatim
from their latest definitions and changed only at asserted, marked points."""
from pathlib import Path
repo = Path('C:/Dev/eightforge-os-estimated-nte')
mig = repo / 'supabase/migrations'
s205 = (mig / '20261127180000_v1_case_a_adjustment_clause_scope.sql').read_text(encoding='utf-8')
s204 = (mig / '20261127120000_v1_case_a_future_adjustment_scope.sql').read_text(encoding='utf-8')
s203 = (mig / '20261127041951_v1_conditional_ceiling_authority_integrity.sql').read_text(encoding='utf-8')
M = '[20261127230000]'

def block(src, start, end='\n$$;\n'):
    i = src.index(start)
    return src[i:src.index(end, i) + len(end)]

def sub(text, old, new):
    assert text.count(old) == 1, (old, text.count(old))
    return text.replace(old, new)

# 3. Role rule.
role = block(s205, 'CREATE OR REPLACE FUNCTION extraction_authority_private.a2_nte_role_withholding(')
role = sub(role,
r"""     AND v_long_pre !~* ('\y(proposed|tentative|estimated|anticipated|projected|quoted|draft|hypothetical'
        || '|illustrative|approximately|approximate|approx|sample)\y|\yfor[[:space:]]+(example|illustration)\y')
     AND v_long_pre !~* ('\y(prior|previous|former|original|historical|old)[[:space:]]+'""",
r"""     -- """ + M + r""" Nonbinding wording before the amount counts unless it
     -- describes the scope compensated ("for estimated quantities of fill").
     AND extraction_authority_private.a2_final_without_scope_phrases(v_long_pre)
       !~* ('\y(proposed|tentative|estimated|anticipated|projected|quoted|draft|hypothetical'
        || '|illustrative|approximately|approximate|approx|sample)\y|\yfor[[:space:]]+(example|illustration)\y')
     -- """ + M + r""" Provisional, indicative, nonbinding or preliminary
     -- compensation (the noun the amount states) is not a fixed ceiling.
     AND extraction_authority_private.a2_final_without_scope_phrases(v_long_pre)
       !~* ('\y(provisional|indicative|non-?binding|preliminary)[[:space:]]+'
        || '((contract|contractor|contractual|total|overall|maximum|agreement)[[:space:]]+){0,2}'
        || '(compensation|fees?|price|sum|amount|value|payments?|ceiling|nte|not[[:space:]-]+to[[:space:]-]+exceed|budget)\y')
     AND v_long_pre !~* ('\y(prior|previous|former|original|historical|old)[[:space:]]+'""")
role = sub(role,
"""       AND NOT extraction_authority_private.a2_final_adjustment_confined(v_next)) THEN""",
"""       AND NOT extraction_authority_private.a2_final_adjustment_confined(v_next)
       -- """ + M + """ A next sentence that calls the ceiling itself estimated or
       -- provisional is the unresolved-applicability rule's; one that denies it
       -- ("the stated ceiling is not an estimate") does not qualify the ceiling.
       AND NOT extraction_authority_private.a2_final_nonbinding_ceiling_reference(v_next)
       AND NOT extraction_authority_private.a2_final_ceiling_binding_affirmation(v_next)) THEN""")

# 4. Withholding chain: unresolved applicability after the amount's own validity,
# role, D1, applicability, token and competing-ceiling checks.
chain = block(s203, 'CREATE OR REPLACE FUNCTION extraction_authority_private.a2_contract_claim_withholding(')
chain = sub(chain,
"""    extraction_authority_private.a2_final_competing_ceiling_withholding(p_snapshot, p_ref, p_fact),
""",
"""    extraction_authority_private.a2_final_competing_ceiling_withholding(p_snapshot, p_ref, p_fact),
    -- """ + M + """ Another sentence calls the established ceiling itself
    -- estimated or provisional: its applicability is unresolved.
    CASE WHEN p_path = '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb
      AND EXISTS (SELECT 1 FROM extraction_authority_private.a2_ceiling_unresolved_sentences(p_snapshot, p_ref))
      THEN 'claim_applicability_unresolved' END,
""")

# 5. Operative context (ceiling only): scope phrases in the lead, and denials.
oper = block(s205, 'CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_operative_context_withholding(')
oper = sub(oper,
"""  IF extraction_authority_private.a2_final_qualifies(v_lead) THEN RETURN 'claim_role_unproven'; END IF;""",
"""  -- """ + M + """ For a ceiling, a qualifier inside the scope compensated
  -- ("Compensation for preliminary engineering services") is not one on it.
  IF extraction_authority_private.a2_final_qualifies(CASE WHEN v_class = 'ceiling'
       THEN extraction_authority_private.a2_final_without_scope_phrases(v_lead) ELSE v_lead END) THEN
    RETURN 'claim_role_unproven';
  END IF;""")
oper = sub(oper,
"""       AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_adjacent.sentence)) THEN""",
"""       AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_adjacent.sentence))
       -- """ + M + """
       AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_ceiling_binding_affirmation(v_adjacent.sentence)) THEN""")
oper = sub(oper,
"""         AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_sentence)) THEN""",
"""         AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_sentence))
         -- """ + M + """
         AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_ceiling_binding_affirmation(v_sentence)) THEN""")

# 6. Note classifier: "must be approved" limits a future increase.
clauses = block(s204, 'CREATE OR REPLACE FUNCTION extraction_authority_private.a2_ceiling_authorization_clauses(')
clauses = sub(clauses,
r"""          || '|with[[:space:]]+prior|without)[[:space:]]+[^.;]{0,100}\y(approv[[:alpha:]]*|authoriz[[:alpha:]]*|amendment|addendum|consent|countersign[[:alpha:]]*)\y')
        AS limited_increase,""",
r"""          || '|with[[:space:]]+prior|without)[[:space:]]+[^.;]{0,100}\y(approv[[:alpha:]]*|authoriz[[:alpha:]]*|amendment|addendum|consent|countersign[[:alpha:]]*)\y')
        -- """ + M + r""" "must be approved by the Board" limits the increase too.
        OR clause ~* '\y(must|shall|will)[[:space:]]+(first[[:space:]]+)?be[[:space:]]+(approved|authorized|authorised|ratified|executed|signed)\y'
        AS limited_increase,""")

# 7. Presentation.
pres = block(s205, 'CREATE OR REPLACE FUNCTION public.read_contract_ceiling_presentation(')
pres = sub(pres,
"""              AND r.withholding_reason IN ('claim_authorization_conditional', 'claim_role_unproven'))""",
"""              AND r.withholding_reason IN ('claim_authorization_conditional', 'claim_role_unproven',
                -- """ + M + """
                'claim_applicability_unresolved'))""")
pres = sub(pres,
"""  SELECT CASE WHEN c.fact_scope = 'withheld' THEN 'authorization_conditional' ELSE 'future_increase' END,""",
"""  SELECT CASE WHEN c.withholding_reason = 'claim_applicability_unresolved' THEN 'applicability_unresolved'
              WHEN c.fact_scope = 'withheld' THEN 'authorization_conditional' ELSE 'future_increase' END,""")
pres = sub(pres,
"""       WHERE qualification.kind = CASE WHEN c.fact_scope = 'withheld'
         THEN 'authorization_conditional' ELSE 'future_increase' END
      HAVING count(*) > 0""",
"""       WHERE c.withholding_reason IS DISTINCT FROM 'claim_applicability_unresolved'
         AND qualification.kind = CASE WHEN c.fact_scope = 'withheld'
         THEN 'authorization_conditional' ELSE 'future_increase' END
      HAVING count(*) > 0
      UNION ALL
      -- """ + M + """ The sentences that leave the ceiling unresolved.
      SELECT string_agg(u.sentence, E'\\n' ORDER BY u.sentence_ordinal)
        FROM extraction_authority_private.a2_ceiling_unresolved_sentences(c.snapshot, c.evidence_ref) u
       WHERE c.withholding_reason = 'claim_applicability_unresolved'
      HAVING count(*) > 0""")

# 8. Revocation.
rev = block(s205, 'INSERT INTO extraction_authority_private.a2_d1_revoked_generations(', '\nON CONFLICT (generation_id) DO NOTHING;\n')
rev = sub(rev, "'20261127180000_v1_case_a_adjustment_clause_scope'", "'20261127230000_v1_estimated_nte_applicability'")
rev = sub(rev, "p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact) = 'claim_authorization_conditional'",
          "p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact)\n         IN ('claim_applicability_unresolved', 'claim_role_unproven', 'claim_authorization_conditional')")

head = (Path(__file__).parent / 'migration-head.sql').read_text(encoding='utf-8')
out = (head
  + "\n-- ── 3. NTE role: 20261127180000's function, three marked changes ────────\n" + role
  + "\n-- ── 4. Withholding chain: 20261127041951's function, one marked change ──\n" + chain
  + "\n-- ── 5. Operative context: 20261127180000's function, three marked changes\n" + oper
  + "\n-- ── 6. Note classifier: 20261127120000's function, one marked change ───\n" + clauses
  + "\n-- ── 7. Presentation: 20261127180000's function, three marked changes ───\n" + pres
  + "\n-- ── 8. Upgrade: revoke verified ceilings the corrected rule now holds ───\n"
  + "-- Same append-only statement as 20261127041951, for the three ceiling\n"
  + "-- reasons this migration can newly produce. Nothing is restored.\n" + rev
  + "\nRESET lock_timeout;\n")
(mig / '20261127230000_v1_estimated_nte_applicability.sql').write_text(out, encoding='utf-8', newline='\n')
print('written', len(out), out.count(M))
