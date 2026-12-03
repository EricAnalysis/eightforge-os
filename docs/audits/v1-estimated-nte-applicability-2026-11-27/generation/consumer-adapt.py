"""Copies the Case A consumer harness (itself the independent audit's harness)
and adds estimated/provisional scenarios. AUDIT_RECORD=1 records the actual
result without assertions (failing-before evidence on the 205 database)."""
from pathlib import Path
src = Path(r'C:/Dev/eightforge-case-a-clauses-evidence/consumers')
dst = Path(r'C:/Dev/eightforge-estimated-nte-evidence/consumers')
dst.mkdir(exist_ok=True)

def sub(s, o, n):
    assert s.count(o) == 1, o
    return s.replace(o, n)

b = (src / 'e2e-consumer-probe.cjs').read_text(encoding='utf-8')
b = sub(b, """  if (label === 'case A complete') {
    assert.equal(financialLoadError, undefined);""", """  if (process.env.AUDIT_RECORD === '1') return;
  if (label === 'case A complete') {
    assert.equal(financialLoadError, undefined);""")
b = sub(b, """  if (process.env.AUDIT_EXPECT_COMPLETE === '1' && label !== 'case A complete') {""",
        """  if (process.env.AUDIT_EXPECT_COMPLETE === '1' && label !== 'case A complete' && !process.env.AUDIT_HELD) {""")
b = sub(b, """  if (process.env.AUDIT_EXPECT_COMPLETE !== '1') {
    // Partial and conditional generations are refused by the strict financial loader.""",
        """  if (process.env.AUDIT_EXPECT_COMPLETE !== '1' || process.env.AUDIT_HELD) {
    // Partial, conditional, unresolved and provisional generations are refused
    // by the strict financial loader, even when the source is otherwise complete.""")
b = sub(b, """  if (label === 'case B') {
    assert.ok(document);""", """  if (process.env.AUDIT_HELD) {
    // Held: no governing or scoped ceiling, no utilization, no overage.
    assert.ok(document);
    assert.equal(ceilingFacts.length, 0);
    assert.equal(validation.facts.nte_amount, null);
    assert.equal(model.exposure.percent, null);
    assert.equal(currentRow.value, 'Unavailable');
    assert.equal(overviewRow.value, 'Unavailable');
    assert.ok(document.withheld.some((fact) => fact.fieldKey === 'nte_amount'
      && fact.reason === process.env.AUDIT_EXPECTED_REASON), JSON.stringify(document.withheld));
    const answers = [portal.body, structured.body, doc.body].map(askText);
    for (const answer of answers) assert.doesNotMatch(answer, /Current authorized contract ceiling|Verified scoped contract ceiling/);
    if (process.env.AUDIT_HELD === 'unresolved') {
      assert.equal(raw.ceilingPresentation.kind, 'applicability_unresolved');
      assert.equal(raw.ceilingPresentation.statedAmount, expected);
      assert.match(raw.ceilingPresentation.condition, new RegExp(process.env.AUDIT_EXPECTED_FRAGMENT));
      assert.deepEqual(currentRow.ceilingPresentation, raw.ceilingPresentation);
      assert.deepEqual(overviewRow.ceilingPresentation, raw.ceilingPresentation);
      assert.deepEqual(validator.ceilingPresentation, raw.ceilingPresentation);
      assert.match(html(currentRow.ceilingPresentation), /Contractual applicability unresolved/);
      for (const answer of answers) {
        assert.match(answer, /Contractual applicability unresolved/);
        assert.match(answer, new RegExp(process.env.AUDIT_EXPECTED_FRAGMENT));
        assert.match(answer, /unavailable for billing comparisons and enforcement/);
      }
    } else {
      assert.notEqual(raw.ceilingPresentation?.kind, 'future_increase');
      for (const answer of answers) assert.match(answer, /unavailable/);
    }
    return;
  }
  if (label === 'case B') {
    assert.ok(document);""")
(dst / 'e2e-consumer-probe.cjs').write_text(b, encoding='utf-8', newline='\n')

r = (src / 'e2e-extended.py').read_text(encoding='utf-8')
r = sub(r, r'ev = Path(r"C:\Dev\eightforge-case-a-clauses-evidence")', r'ev = Path(r"C:\Dev\eightforge-estimated-nte-evidence")')
r = sub(r, 'out = ev / "consumers" / "out"', 'out = ev / "consumers" / ("out-" + os.environ["AUDIT_TEMPLATE"])')
r = sub(r, r'repo = Path(r"C:\Dev\eightforge-os-case-a-clauses")', r'repo = Path(r"C:\Dev\eightforge-os-estimated-nte")')
r = sub(r, 'scratch = (ev / "final-db" / "disposable-socket.txt").read_text().strip()', 'scratch = (ev / os.environ["AUDIT_SOCKET_FILE"]).read_text().strip()')
r = sub(r, r'assert re.fullmatch(r"/var/tmp/ef-case-a-clauses-final\.[A-Za-z0-9]+", scratch), scratch',
        r'assert re.fullmatch(r"/var/tmp/ef-estimated-nte(-final)?\.[A-Za-z0-9]+", scratch), scratch')
r = sub(r, 'h.DB_PORT = "55693"', 'h.DB_PORT = os.environ["AUDIT_DB_PORT"]')
r = sub(r, '-T baseline {database}', '-T {os.environ["AUDIT_TEMPLATE"]} {database}')
i = r.index('# The independent cases are in the committed suite')
j = r.index('seed = head + ')
P1 = 'Contractor compensation under this agreement shall not exceed ${}.'
new = f"""# Estimated / provisional scenarios (producer cases from the committed suite).
fixtures = [r for r in fixtures if r[0] in ['case A', 'case B', 'case A complete']]
est = ['{P1.format('833,640')}', 'Increasing this estimated NTE requires Board approval.']
prov = ['Provisional contractor compensation under this agreement shall not exceed $833,644.', 'Increasing this NTE requires Board approval.']
costs = ['{P1.format('412,375')}', 'The estimated project costs are summarized in Exhibit C.']
clar = ['{P1.format('833,640')}', 'Increasing this NTE requires Board approval.']
fixtures += [
 ('estimated ceiling', 'c0a5e000-0000-4000-8000-000000000031','c0a5e000-0000-4000-8000-000000000041','n06_gerund_estimated_ceiling_control','833640', est, 'Increasing this estimated NTE requires Board approval', ''),
 ('estimated ceiling complete', 'c0a5e000-0000-4000-8000-000000000032','c0a5e000-0000-4000-8000-000000000042',None,'833640', est, 'Increasing this estimated NTE requires Board approval', ''),
 ('provisional complete', 'c0a5e000-0000-4000-8000-000000000033','c0a5e000-0000-4000-8000-000000000043',None,'833644', prov, '', ''),
 ('estimated costs complete', 'c0a5e000-0000-4000-8000-000000000034','c0a5e000-0000-4000-8000-000000000044',None,'412375', costs, '', ''),
 ('clarified complete', 'c0a5e000-0000-4000-8000-000000000035','c0a5e000-0000-4000-8000-000000000045',None,'833640', clar, 'Increasing this NTE requires Board approval', ''),
]
HELD = {{'estimated ceiling': ('unresolved', 'claim_applicability_unresolved'),
        'estimated ceiling complete': ('unresolved', 'claim_applicability_unresolved'),
        'provisional complete': ('provisional', 'claim_role_unproven')}}

"""
r = r[:i] + new + r[j:]
r = sub(r, """                        AUDIT_EXPECT_COMPLETE="1" if case is None else "0")""",
        """                        AUDIT_EXPECT_COMPLETE="1" if case is None else "0",
                        AUDIT_HELD=HELD.get(label, ('', ''))[0], AUDIT_EXPECTED_REASON=HELD.get(label, ('', ''))[1])""")
(dst / 'e2e-extended.py').write_text(r, encoding='utf-8', newline='\n')
print('ok')
