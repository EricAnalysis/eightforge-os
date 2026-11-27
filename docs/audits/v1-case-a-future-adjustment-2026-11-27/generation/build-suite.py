"""Assembles scripts/sql/verify-v1-case-a-future-adjustment.sql from the
repository's conditional-authority harness, the case inventory, and the real
producer output (case-a-producer.json). The A1 publication, A2 promotion,
guarded reader and presentation calls are the harness's own, unchanged."""
import json
from pathlib import Path

gen = Path('C:/Dev/eightforge-case-a-closure-evidence/gen')
repo = Path('C:/Dev/eightforge-os-case-a-closure')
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

header = ('-- V1 Case A future-adjustment regression (20261127120000). Real evidence_v1\n'
          '-- producer and normalization-candidate output for each fixture, then A1\n'
          '-- publication, A2 promotion, the guarded scoped reader, the current-document\n'
          '-- reader and the ceiling presentation. Generated from the conditional-\n'
          '-- authority harness; see docs/audits/v1-case-a-future-adjustment-2026-11-27.\n')
(repo / 'scripts/sql/verify-v1-case-a-future-adjustment.sql').write_text(header + harness, encoding='utf-8', newline='\n')
print('suite cases', len(cases))
