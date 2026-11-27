"""Builds migration 20261127180000 from migration 20261127120000's text. Each
re-created function is copied verbatim and changed only at asserted, marked
substitutions."""
from pathlib import Path
repo = Path('C:/Dev/eightforge-os-case-a-clauses')
src = (repo / 'supabase/migrations/20261127120000_v1_case_a_future_adjustment_scope.sql').read_text(encoding='utf-8')
M = '[20261127180000]'

def block(start_marker, end_marker='\n$$;\n'):
    i = src.index(start_marker)
    j = src.index(end_marker, i) + len(end_marker)
    return src[i:j]

def sub(text, old, new):
    assert text.count(old) == 1, (old, text.count(old))
    return text.replace(old, new)

adjust = block('CREATE FUNCTION extraction_authority_private.a2_final_ceiling_adjustment(')
adjust = adjust.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION', 1)
adjust = sub(adjust,
r"""         OR p_clause ~* (np.ref || '[[:space:]]+(may|can|could|might|shall|will)[[:space:]]+(not[[:space:]]+)?'
           || '(only[[:space:]]+)?(increase|rise|change)\y'))""",
r"""         OR p_clause ~* (np.ref || '[[:space:]]+(may|can|could|might|shall|will)[[:space:]]+(not[[:space:]]+)?'
           || '(only[[:space:]]+)?(increase|rise|change)\y')
         -- """ + M + r""" Gerund subject: the clause opens with the change of
         -- the ceiling ("Increasing this NTE requires prior Board approval").
         OR p_clause ~* ('^[^[:alnum:]]*(increasing|raising|amending|adjusting|modifying|revising|supplementing'
           || '|reducing|decreasing|exceeding)[[:space:]]+' || np.ref))""")

role = block('CREATE OR REPLACE FUNCTION extraction_authority_private.a2_nte_role_withholding(')
role = sub(role,
"""     AND v_long_post !~* c_following
""",
"""     -- """ + M + """ Conditions and nonbinding wording after the amount are
     -- tested without the clauses that only change the ceiling later ("…
     -- $284,650, but the parties may increase this NTE only after …").
     AND extraction_authority_private.a2_final_without_adjustments(v_long_post) !~* c_following
""")
role = sub(role,
"""     AND regexp_replace(v_long_post, '\\n[[:space:]]*(\\(?[0-9]+(\\.[0-9]+)*[.)]?|\\([a-z]\\)|[ivx]+[.)])[[:space:]].*$', '')
         !~* c_nonoperative""",
"""     AND extraction_authority_private.a2_final_without_adjustments(
           regexp_replace(v_long_post, '\\n[[:space:]]*(\\(?[0-9]+(\\.[0-9]+)*[.)]?|\\([a-z]\\)|[ivx]+[.)])[[:space:]].*$', ''))
         !~* c_nonoperative""")

operative = block('CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_operative_context_withholding(')
operative = sub(operative,
"""  IF extraction_authority_private.a2_final_qualifies(v_tail)
     AND NOT extraction_authority_private.a2_final_modification(v_tail) THEN""",
"""  IF extraction_authority_private.a2_final_qualifies(v_tail)
     AND NOT extraction_authority_private.a2_final_modification(v_tail)
     -- """ + M + """ The rest of the claim's sentence only changes the ceiling later.
     AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_tail)) THEN""")

src203 = (repo / 'supabase/migrations/20261127041951_v1_conditional_ceiling_authority_integrity.sql').read_text(encoding='utf-8')
i = src203.index('CREATE OR REPLACE FUNCTION public.read_contract_ceiling_presentation(')
presentation = src203[i:src203.index('\n$$;\n', i) + len('\n$$;\n')]
presentation = sub(presentation,
"""        AND NOT extraction_authority_private.a2_nte_prospective_change(span.page_text, span.kw, span.ce)""",
"""        -- """ + M + """ A later-adjustment clause in the same sentence ("…, but the
        -- parties may increase this NTE by written amendment") is not a
        -- prospective change of the stated amount.
        AND NOT extraction_authority_private.a2_nte_prospective_change_scoped(span.page_text, span.kw, span.ce)""")

revocation = block('INSERT INTO extraction_authority_private.a2_d1_revoked_generations(', '\nON CONFLICT (generation_id) DO NOTHING;\n')
revocation = sub(revocation, "'20261127120000_v1_case_a_future_adjustment_scope'", "'20261127180000_v1_case_a_adjustment_clause_scope'")

head = (Path(__file__).parent / 'migration-head.sql').read_text(encoding='utf-8')
out = (head
  + "\n-- ── 1. Ceiling adjustment: 20261127120000's function, one marked change ──\n" + adjust
  + "\n-- ── 3. NTE role: 20261127120000's function, two marked changes ──────────\n" + role
  + "\n-- ── 4. Operative context: 20261127120000's function, one marked change ──\n" + operative
  + "\n-- ── 5. Presentation: 20261127041951's function, one marked change ──────\n" + presentation
  + "\n-- ── 6. Upgrade: same append-only revocation statement as 20261127120000 ─\n"
  + "-- Nothing previously withheld or revoked is restored here.\n" + revocation
  + "\nRESET lock_timeout;\n")
(repo / 'supabase/migrations/20261127180000_v1_case_a_adjustment_clause_scope.sql').write_text(out, encoding='utf-8', newline='\n')
print('written', len(out))
