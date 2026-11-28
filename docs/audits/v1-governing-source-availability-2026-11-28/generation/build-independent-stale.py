"""Copies the independent 207 audit's E2E pair (e2e-finance.py seeds and records
every scenario; e2e-stale.py revokes / fails the governing amendment and
re-probes) unchanged except for paths, so it runs against the final 208 replay
and this checkout. The audit's consumer probe and producer inventory are copied
byte-for-byte."""
from pathlib import Path
import shutil
audit = Path(r'C:/Dev/eightforge-crossdoc-207-audit-evidence/finance')
dst = Path(r'C:/Dev/eightforge-availability-evidence/independent/finance')
(dst / 'consumers').mkdir(parents=True, exist_ok=True)
(dst / 'gen').mkdir(parents=True, exist_ok=True)
shutil.copyfile(audit / 'consumers' / 'e2e-consumer-probe.cjs', dst / 'consumers' / 'e2e-consumer-probe.cjs')
shutil.copyfile(audit / 'gen' / 'crossdoc-producer.json', dst / 'gen' / 'crossdoc-producer.json')
for name in ['e2e-finance.py', 'e2e-stale.py']:
    r = (audit / name).read_text(encoding='utf-8').replace('\r\n', '\n')
    for o, n in [
        (r'ev = Path(r"C:\Dev\eightforge-crossdoc-207-audit-evidence\finance")', r'ev = Path(r"C:\Dev\eightforge-availability-evidence\independent\finance")'),
        (r'repo = Path(r"C:\Dev\eightforge-crossdoc-207-independent")', r'repo = Path(r"C:\Dev\eightforge-os-availability")'),
        (r'assert re.fullmatch(r"/var/tmp/ef-crossdoc[^/]*\.[A-Za-z0-9]+", scratch), scratch',
         r'assert re.fullmatch(r"/var/tmp/ef-availability-final\.[A-Za-z0-9]+", scratch), scratch'),
        ('port = "55819"', 'port = "55829"'),
    ]:
        assert r.count(o) == 1, (name, o)
        r = r.replace(o, n)
    (dst / name).write_text(r, encoding='utf-8', newline='\n')
print('ok')
