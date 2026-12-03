"""Summarizes the UTF-16 app gate logs."""
import re, sys
from pathlib import Path
d = Path(sys.argv[1] if len(sys.argv) > 1 else r'C:/Dev/eightforge-availability-evidence/app')
ansi = re.compile(r'\x1b\[[0-9;]*m')
def text(name):
    raw = (d / name).read_bytes()
    enc = 'utf-16' if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else 'utf-8'
    return ansi.sub('', raw.decode(enc, errors='replace'))
for name in ['build.log', 'focused-vitest.log', 'neenah-eml.log', 'golden-export.log', 'golden-pricing-pinned.log', 'full-vitest.log']:
    if not (d / name).exists():
        continue
    t = text(name)
    print('==', name)
    for line in t.splitlines():
        s = line.strip()
        if re.match(r'(Test Files|Tests)\s', s) or s.startswith('FAIL ') or re.search(r'Generating static pages|✓ Compiled|exportComplete|"complete"|missing', s):
            print('  ', s[:220])
