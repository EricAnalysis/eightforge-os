"""Semantic comparison of the independent audit's recorded consumer results:
207 (audit's own run) vs the final 208 replay with this checkout."""
import json, re
from pathlib import Path
A = Path(r'C:/Dev/eightforge-crossdoc-207-audit-evidence/finance/consumers/out-after207')
B = Path(r'C:/Dev/eightforge-availability-evidence/independent/finance/consumers/out-baseline')

def first(text):
    return (text or '').split('\n')[0][:70]

def fields(path):
    for line in path.read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if line.startswith('{') and '"probe"' in line:
            o = json.loads(line)
            body = lambda k: first(((o.get(k) or {}).get('body') or {}).get('answer'))
            note = o.get('renderedNote')
            return {
                'truth': (o.get('currentRow') or {}).get('value'), 'overview': (o.get('overviewRow') or {}).get('value'),
                'note': note.get('kind') if isinstance(note, dict) else note, 'validationNte': o.get('validationNte'),
                'utilization': o.get('overviewUtilization'),
                'loader': (o.get('financialLoadError') or {}).get('status') or ('LOADS' if o.get('financial') else None),
                'portal': body('portal'), 'structured': body('structured'), 'document': body('document'),
            }
    return None

rows = []
changed = 0
for f in sorted(A.glob('real-*.log')):
    a, b = fields(f), fields(B / f.name)
    label = f.name[5:-4]
    diff = {k: (a[k], b[k]) for k in a if a[k] != b[k]}
    changed += bool(diff)
    rows.append(f"{label:34} {'CHANGED' if diff else 'same   '} final: truth={b['truth']} overview={b['overview']} note={b['note']} "
                f"loader={b['loader']} portal={b['portal']!r}")
    for k, (x, y) in diff.items():
        rows.append(f"    {k}: 207={x!r} -> 208={y!r}")
out = '\n'.join(rows) + f"\nscenarios={len(list(A.glob('real-*.log')))} changed={changed}\n"
(Path(r'C:/Dev/eightforge-availability-evidence/independent/compare.txt')).write_text(out, encoding='utf-8')
print(out)
