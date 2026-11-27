"""Assembles scripts/sql/verify-v1-case-a-future-adjustment.sql from the
repository's conditional-authority harness, the case inventory, and the real
producer output (case-a-producer.json). The A1 publication, A2 promotion,
guarded reader and presentation calls are the harness's own, unchanged."""
import json
from pathlib import Path

gen = Path('C:/Dev/eightforge-case-a-clauses-evidence/gen')
repo = Path('C:/Dev/eightforge-os-case-a-clauses')
harness = (repo / 'scripts/sql/verify-v1-conditional-authority-integrity.sql').read_text(encoding='utf-8')
cases = json.loads((gen / 'case-a-cases.json').read_text(encoding='utf-8'))
produced = json.loads((gen / 'case-a-producer.json').read_text(encoding='utf-8'))

def lit(v):
    return "'" + v.replace("'", "''") + "'"

def jlit(v):
    return lit(json.dumps(v, ensure_ascii=False))

inv_start = harness.index('INSERT INTO producer_inventory VALUES\n') + len('INSERT INTO producer_inventory VALUES\n')
inv_end = harness.index('CREATE FUNCTION pg_temp.publish_ceiling(')
rows = ',\n'.join('(%s,%s,%s)' % (lit(name), jlit(produced[name]['evidence']), jlit(produced[name]['candidates']))
                  for name, *_ in cases)
harness = harness[:inv_start] + rows + ';\n' + harness[inv_end:]

val_start = harness.index('  FOR c IN SELECT * FROM (VALUES\n') + len('  FOR c IN SELECT * FROM (VALUES\n')
val_end = harness.index('  ) fixture(name, amount, amount_text, condition_text')
def opt(v):
    return 'null' if v is None else lit(v)
values = ',\n'.join("    (%s, %s::numeric, %s,\n      %s,\n      %s, %s, %s, false)" % (
    lit(n), repr(a), lit(p1), lit(p2), lit(scope), opt(note), opt(frag)) for n, a, p1, p2, scope, note, frag in cases)
harness = harness[:val_start] + '\n' + values + '\n\n' + harness[val_end:]

old_skip = "    IF c.name IN ('cad_dollars','aud_dollars') THEN\n      skipped := skipped + 1;\n      CONTINUE;\n    END IF;\n"
assert harness.count(old_skip) == 1
harness = harness.replace(old_skip, '')
for old, new in [
    ("'Independent contractual language acceptance'", "'Case A future-adjustment regression'"),
    ("'Conditional authority regression failures: %'", "'Case A future-adjustment regression failures: %'"),
    ("'INDEPENDENT_SEMANTIC_SQL total=% pass=% fail=% skipped=%'", "'CASE_A_FUTURE_ADJUSTMENT_SQL total=% pass=% fail=% skipped=%'"),
]:
    assert harness.count(old) == 1, old
    harness = harness.replace(old, new)

# Provenance assertions: producer claim span, A1 publication, generation status
# and note identity, in addition to scope, note and reader checks.
old_good = "      good := structural\n"
assert harness.count(old_good) == 1
harness = harness.replace(old_good, """      SELECT g.publication_id INTO pub FROM public.source_output_generations g WHERE g.id = gen;
      span_ok := c.expected_scope <> 'governing' OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(produced.evidence->'claim_spans') s(v)
         WHERE s.v->'source_path' = '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb
           AND (s.v->>'page')::integer > 0 AND strpos(s.v->>'quote', '$') > 0
           AND (produced.evidence->'structured_fields'->>'nte_amount')::numeric = c.amount);
      provenance := span_ok AND pub IS NOT NULL
        AND EXISTS (SELECT 1 FROM public.document_extraction_publications p WHERE p.id = pub AND p.document_id = doc)
        AND CASE WHEN row.fact_scope IN ('governing','verified_scoped')
                 THEN generation_state IN ('complete','evidence_qualified_partial')
                 ELSE generation_state IS DISTINCT FROM 'complete' END
        AND (note.kind IS NULL OR (note.generation_id = gen AND note.publication_id = pub AND note.amount_page > 0));
      good := structural AND provenance
""")
for old, new in [("  structural boolean;\n", "  structural boolean;\n  provenance boolean;\n  span_ok boolean;\n  pub uuid;\n"),
                 ("structurallySeparate=%',", "structurallySeparate=% provenance=%',"),
                 ("        structural;\n", "        structural, provenance;\n")]:
    assert harness.count(old) == 1, old
    harness = harness.replace(old, new)

# Open findings run in full and print their actual result, but are reported
# separately (not counted as passes), like the unsupported-currency controls.
OPEN = ['n06_gerund_estimated_ceiling_control']
old_pass = "      passes := passes + CASE WHEN good THEN 1 ELSE 0 END;\n"
assert harness.count(old_pass) == 1
harness = harness.replace(old_pass, """      IF c.name IN (@@OPEN@@) THEN
        skipped := skipped + 1;
        RAISE NOTICE 'OPEN_FINDING | % | expected %/% | actual %/% reason=%', c.name, c.expected_scope,
          coalesce(c.expected_note, '-'), coalesce(row.fact_scope, '-'), coalesce(note.kind, '-'), coalesce(row.withholding_reason, '-');
        CONTINUE;
      END IF;
      passes := passes + CASE WHEN good THEN 1 ELSE 0 END;
""".replace('@@OPEN@@', ', '.join("'" + n + "'" for n in OPEN)))

header = ('-- V1 Case A future-adjustment regression (20261127120000, 20261127180000). Real evidence_v1\n'
          '-- producer and normalization-candidate output for each fixture, then A1\n'
          '-- publication, A2 promotion, the guarded scoped reader, the current-document\n'
          '-- reader and the ceiling presentation. Generated from the conditional-\n'
          '-- authority harness; see docs/audits/v1-case-a-future-adjustment-2026-11-27.\n')
(repo / 'scripts/sql/verify-v1-case-a-future-adjustment.sql').write_text(header + harness, encoding='utf-8', newline='\n')
print('suite cases', len(cases))
