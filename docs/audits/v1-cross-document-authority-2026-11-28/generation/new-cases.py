"""The committed 69-case inventory (20261127230000), e13's closed limitation, and
the independent 206 audit's semantic cases (exact text and amounts)."""
import json
from pathlib import Path
R = Path('C:/Dev/eightforge-os-crossdoc')
G = Path('C:/Dev/eightforge-crossdoc-evidence/gen')
cases = json.loads((R / 'docs/audits/v1-estimated-nte-applicability-2026-11-27/generation/case-a-cases.json')
                   .read_text(encoding='utf-8'))
for c in cases:
    if c[0] == 'e13_estimated_cost_of_future_increase':
        # [20261128010000] The note is no longer lost when "and its estimated cost" splits the clause.
        c[4:7] = ['governing', 'future_increase', 'must be approved by the Board']
ind = json.loads(Path('C:/Dev/eightforge-estimated-206-audit-evidence/semantic-cases.json').read_text(encoding='utf-8'))
amounts = {c[1] for c in cases}
for c in ind:
    if c[1] in amounts:
        continue  # the original n06 and provisional cases are already gating
    cases.append(['k_' + c[0]] + list(c[1:7]))
names = [c[0] for c in cases]
assert len(names) == len(set(names))
(G / 'case-a-cases.json').write_text(json.dumps(cases, indent=1, ensure_ascii=False), encoding='utf-8')
print(len(cases))
