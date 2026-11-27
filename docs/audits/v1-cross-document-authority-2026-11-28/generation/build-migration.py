"""Builds migration 20261128010000. Re-created functions are copied verbatim
from their latest definitions and changed only at asserted, marked points."""
from pathlib import Path
repo = Path('C:/Dev/eightforge-os-crossdoc')
mig = repo / 'supabase/migrations'
s206 = (mig / '20261127230000_v1_estimated_nte_applicability.sql').read_text(encoding='utf-8')
M = '[20261128010000]'

def block(src, start, end='\n$$;\n'):
    i = src.index(start)
    return src[i:src.index(end, i) + len(end)]

def sub(text, old, new):
    assert text.count(old) == 1, (old, text.count(old))
    return text.replace(old, new)

clauses = block(s206, 'CREATE OR REPLACE FUNCTION extraction_authority_private.a2_ceiling_authorization_clauses(')
# (a) The sentence before each sentence, for an anaphoric "Any increase …".
clauses = sub(clauses,
"""      CROSS JOIN LATERAL extraction_authority_private.a2_final_document_sentences(p_snapshot)
        WITH ORDINALITY AS s(sentence, ordinal)
      CROSS JOIN LATERAL extraction_authority_private.a2_final_clauses(s.sentence, false)
        WITH ORDINALITY AS part(clause, ord)""",
"""      -- """ + M + """ Each sentence with the one before it.
      CROSS JOIN LATERAL (SELECT x.sentence, x.ordinal, lag(x.sentence) OVER (ORDER BY x.ordinal) AS preceding
          FROM extraction_authority_private.a2_final_document_sentences(p_snapshot)
            WITH ORDINALITY AS x(sentence, ordinal)) s
      CROSS JOIN LATERAL extraction_authority_private.a2_final_clauses(s.sentence, false)
        WITH ORDINALITY AS part(clause, ord)""")
clauses = sub(clauses,
"""           extraction_authority_private.a2_final_ceiling_reference(part.clause) AS ceiling_reference,""",
"""           -- """ + M + """ "Any increase requires a signed written amendment"
           -- opening a sentence refers to the ceiling only when the sentence
           -- before it names the ceiling or states the claim.
           extraction_authority_private.a2_final_ceiling_reference(part.clause)
             OR (part.ord = 1 AND part.clause ~* ('^[^[:alnum:]]*(any|each|every)[[:space:]]+'
                 || '((further|future|subsequent|later)[[:space:]]+)?(increase|raise|adjustment|amendment|modification)s?'
                 || '[[:space:]]+(requires?|shall|must|will|may|is|are|needs?)\\y')
               AND (extraction_authority_private.a2_final_ceiling_reference(coalesce(s.preceding, ''))
                 OR strpos(coalesce(s.preceding, ''), substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0))
             AS ceiling_reference,
           part.ord = 1 AND part.clause ~* ('^[^[:alnum:]]*(any|each|every)[[:space:]]+'
                 || '((further|future|subsequent|later)[[:space:]]+)?(increase|raise|adjustment|amendment|modification)s?'
                 || '[[:space:]]+(requires?|shall|must|will|may|is|are|needs?)\\y')
               AND (extraction_authority_private.a2_final_ceiling_reference(coalesce(s.preceding, ''))
                 OR strpos(coalesce(s.preceding, ''), substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0)
             AS anaphoric_change,""")
clauses = sub(clauses,
"""      extraction_authority_private.a2_final_ceiling_adjustment(clause) AS changes_ceiling,""",
"""      extraction_authority_private.a2_final_ceiling_adjustment(clause)
        -- """ + M + """
        OR anaphoric_change AS changes_ceiling,""")
# (b) A sentence whose increase clause and condition clause are separate.
clauses = sub(clauses,
"""  -- [20261127120000] A leading condition can precede the clause that raises
  -- the ceiling ("Upon a signed amendment, the City may increase the stated
  -- ceiling"); it qualifies the increase, and the sentence is the notice.
  SELECT 'future_increase', min(c.sentence), c.sentence_ordinal, 1
    FROM classified c
   WHERE c.sentence ~* '^[^[:alnum:]]*(if|unless|when|once|after|upon|following|provided)\\y'
   GROUP BY c.sentence_ordinal
  HAVING NOT bool_or(c.effect IS NOT NULL)
     AND bool_or(c.clause_ordinal = 1 AND extraction_authority_private.a2_final_condition_precedent(c.clause))
     AND bool_or(c.changes_ceiling AND c.ceiling_reference""",
"""  -- [20261127120000] A leading condition can precede the clause that raises
  -- the ceiling ("Upon a signed amendment, the City may increase the stated
  -- ceiling"); it qualifies the increase, and the sentence is the notice.
  -- """ + M + """ Generalized: the condition can be in any other clause of the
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
     AND bool_or(c.changes_ceiling AND c.ceiling_reference""")

head = (Path(__file__).parent / 'migration-head.sql').read_text(encoding='utf-8')
out = (head
  + "\n-- ── 3. Note classifier: 20261127230000's function, four marked changes ──\n" + clauses
  + "\nRESET lock_timeout;\n")
(mig / '20261128010000_v1_cross_document_ceiling_qualification.sql').write_text(out, encoding='utf-8', newline='\n')
print('written', len(out), out.count(M))
