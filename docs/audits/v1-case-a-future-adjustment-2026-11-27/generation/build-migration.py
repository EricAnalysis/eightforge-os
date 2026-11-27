"""Builds migration 204 from migration 203's text. Each re-created function is
copied verbatim and changed only at asserted, marked substitutions."""
from pathlib import Path
repo = Path('C:/Dev/eightforge-os-case-a-closure')
src = (repo / 'supabase/migrations/20261127041951_v1_conditional_ceiling_authority_integrity.sql').read_text(encoding='utf-8')

def block(start_marker, end_marker='\n$$;\n'):
    i = src.index(start_marker)
    j = src.index(end_marker, i) + len(end_marker)
    return src[i:j]

def sub(text, old, new, count=1):
    assert text.count(old) == count, (old, text.count(old))
    return text.replace(old, new)

clauses = block('CREATE OR REPLACE FUNCTION extraction_authority_private.a2_ceiling_authorization_clauses(')
clauses = sub(clauses,
"""      extraction_authority_private.a2_final_modification(clause)
        OR (ceiling_reference AND clause ~* '\y(may|can|could)[[:space:]]+[^.;]{0,50}\y(raise|increase)\y') AS changes_ceiling,""",
"""      -- [20261127120000] The same subject-bound test as the conditioned-
      -- ceiling check: the clause changes the ceiling itself.
      extraction_authority_private.a2_final_ceiling_adjustment(clause) AS changes_ceiling,""")
clauses = sub(clauses,
"""    FROM classified c WHERE c.named_condition
    GROUP BY c.sentence_ordinal HAVING NOT bool_or(c.effect IS NOT NULL);
$$;""",
"""    FROM classified c WHERE c.named_condition
    GROUP BY c.sentence_ordinal HAVING NOT bool_or(c.effect IS NOT NULL)
  UNION ALL
  -- [20261127120000] A leading condition can precede the clause that raises
  -- the ceiling ("Upon a signed amendment, the City may increase the stated
  -- ceiling"); it qualifies the increase, and the sentence is the notice.
  SELECT 'future_increase', min(c.sentence), c.sentence_ordinal, 1
    FROM classified c
   WHERE c.sentence ~* '^[^[:alnum:]]*(if|unless|when|once|after|upon|following|provided)\\y'
   GROUP BY c.sentence_ordinal
  HAVING NOT bool_or(c.effect IS NOT NULL)
     AND bool_or(c.clause_ordinal = 1 AND extraction_authority_private.a2_final_condition_precedent(c.clause))
     AND bool_or(c.changes_ceiling AND c.ceiling_reference
       AND c.clause ~* '\\y(increas[[:alpha:]]*|rais[[:alpha:]]*|exceed[[:alpha:]]*|additional[[:space:]]+funding)\\y')
     AND NOT bool_or(c.ceiling_reference AND NOT c.changes_ceiling);
$$;""")

operative = block('CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_operative_context_withholding(')
operative = sub(operative,
"""       AND extraction_authority_private.a2_final_qualifies(v_adjacent.sentence)
       AND NOT extraction_authority_private.a2_final_modification(v_adjacent.sentence) THEN""",
"""       AND extraction_authority_private.a2_final_qualifies(v_adjacent.sentence)
       AND NOT extraction_authority_private.a2_final_modification(v_adjacent.sentence)
       -- [20261127120000] A qualification confined to a future change of the ceiling.
       AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_adjacent.sentence)) THEN""")
operative = sub(operative,
"""           OR v_sentence ~* '\yonly[[:space:]]+if\y')
         AND NOT extraction_authority_private.a2_final_modification(v_sentence) THEN""",
"""           OR v_sentence ~* '\yonly[[:space:]]+if\y')
         AND NOT extraction_authority_private.a2_final_modification(v_sentence)
         -- [20261127120000] A qualification confined to a future change of the ceiling.
         AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_sentence)) THEN""")

role = block('CREATE OR REPLACE FUNCTION extraction_authority_private.a2_nte_role_withholding(')
role = sub(role,
"""       AND NOT extraction_authority_private.a2_final_modification(v_next)) THEN""",
"""       AND NOT extraction_authority_private.a2_final_modification(v_next)
       -- [20261127120000] The active and intransitive forms ("the parties may
       -- increase this NTE", "this NTE may increase"), confined to the change.
       AND NOT extraction_authority_private.a2_final_adjustment_confined(v_next)) THEN""")

revocation = block('INSERT INTO extraction_authority_private.a2_d1_revoked_generations(', '\nON CONFLICT (generation_id) DO NOTHING;\n')
revocation = sub(revocation, "'20261127041951_v1_conditional_ceiling_authority_integrity'", "'20261127120000_v1_case_a_future_adjustment_scope'")

header = Path('C:/Dev/eightforge-case-a-closure-evidence/gen/migration-head.sql').read_text(encoding='utf-8')
tail = Path('C:/Dev/eightforge-case-a-closure-evidence/gen/migration-tail.sql').read_text(encoding='utf-8')
out = (header + "\n-- ── 3. The note classifier: 20261127041951's function, two marked changes ─\n" + clauses
  + "\nREVOKE ALL ON FUNCTION extraction_authority_private.a2_ceiling_authorization_clauses(jsonb,text)\n  FROM PUBLIC, anon, authenticated, service_role;\n"
  + "\n-- ── 4. Operative context: 20261127041951's function, two marked changes ───\n" + operative
  + "\n-- ── 5. NTE role: 20261127041951's function, one marked change ────────────\n" + role
  + tail.replace('@@REVOCATION@@', revocation.rstrip('\n')))
(repo / 'supabase/migrations/20261127120000_v1_case_a_future_adjustment_scope.sql').write_text(out, encoding='utf-8', newline='\n')
print('written', len(out))
