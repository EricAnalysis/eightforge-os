from pathlib import Path
p = Path(r'C:/Dev/eightforge-os-availability/docs/audits/v1-governing-source-availability-2026-11-28/V1-GOVERNING-SOURCE-AVAILABILITY-REMEDIATION.md')
t = p.read_text(encoding='utf-8')
fill = {
    '{{DISPOSITION}}': 'V1_AUTHORITY_AVAILABILITY_READY_FOR_REAUDIT',
    '{{BUILD}}': 'pass, 69/69 static pages',
    '{{FOCUSED}}': '1,633 passed, 5 skipped (132 files; the set now includes the new availability, freshness, presentation and server precedence tests)',
    '{{NEENAH}}': '28 passed',
    '{{GOLDEN_EXPORT}}': '12/13 (missing 2026-007 cover); JSON identical to the 207 round',
    '{{GOLDEN_PRICING}}': '1 passed, **1 failed** (row 6.9), 3 skipped; failure text identical to the 207 round',
    '{{FULL}}': ('8,247 passed, **4 failed**, 165 skipped (725 files). These are the same four inherited assertions: import boundaries ×2, Linear delivery boundary, and replay service_role fidelity '
                 '(offender `gate3-disposable-bootstrap.sql`). Every failure detail is identical to the 207 round, so this change adds no new edge. +9 passes and +2 files are the new tests.'),
}
for k, v in fill.items():
    assert t.count(k) == 1, k
    t = t.replace(k, v)
assert '{{' not in t
p.write_bytes(t.encode('utf-8'))
print('ok')
