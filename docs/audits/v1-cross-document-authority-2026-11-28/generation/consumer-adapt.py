"""Two-document consumer harness. The probe keeps the audited consumer calls
(governed-facts route, Project Truth, Overview, Validator workspace, three Ask
routes, strict loadValidatorSourceSnapshot + financial rules + routing +
exposure); only its assertions are replaced by per-scenario expectations."""
from pathlib import Path
src = Path(r'C:/Dev/eightforge-estimated-nte-evidence/consumers')
dst = Path(r'C:/Dev/eightforge-crossdoc-evidence/consumers')
dst.mkdir(exist_ok=True)
b = (src / 'e2e-consumer-probe.cjs').read_text(encoding='utf-8')
i = b.index("  if (process.env.AUDIT_RECORD === '1') return;")
j = b.index("\n}\n\n(async () => {")
assertions = r"""  if (process.env.AUDIT_RECORD === '1') return;
  const expect = process.env.AUDIT_EXPECT;           // governs | unresolved | conflict
  const amount = Number(process.env.AUDIT_EXPECTED_NTE);
  const answers = [portal.body, structured.body, doc.body].map(askText);
  const note = raw.ceilingPresentation;
  if (expect === 'governs') {
    assert.ok(String(currentRow.value).includes(amount.toLocaleString('en-US')), String(currentRow.value));
    assert.ok(String(overviewRow.value).includes(amount.toLocaleString('en-US')), String(overviewRow.value));
    assert.notEqual(note?.kind, 'applicability_unresolved');
    for (const answer of answers.slice(0, 2)) assert.ok(answer.includes(amount.toLocaleString('en-US')), answer);
  } else {
    const held = expect === 'conflict' ? /^(Unavailable|Conflicting amendment ceilings)$/ : /^Unavailable$/;
    assert.match(String(currentRow.value), held);
    assert.match(String(overviewRow.value), held);
    for (const answer of answers) assert.doesNotMatch(answer, /Current authorized contract ceiling|Verified scoped contract ceiling/);
  }
  if (expect === 'unresolved') {
    // The governing amendment's own sentence, bound to its served generation; the base amount as stated evidence.
    assert.equal(note?.kind, 'applicability_unresolved');
    assert.equal(note.statedAmount, amount);
    assert.equal(note.statedDocumentId, documentId);
    assert.equal(note.documentId, process.env.AUDIT_QUALIFYING_DOC);
    const qualifying = raw.facts.documents.find((entry) => entry.documentId === note.documentId);
    assert.equal(note.publicationId, qualifying.publicationId);
    assert.equal(note.generationId, qualifying.generationId);
    assert.match(note.condition, /is provisional/);
    assert.deepEqual(currentRow.ceilingPresentation, note);
    assert.deepEqual(overviewRow.ceilingPresentation, note);
    assert.deepEqual(validator.ceilingPresentation, note);
    assert.match(html(currentRow.ceilingPresentation), /Contractual applicability unresolved/);
    for (const answer of answers) {
      assert.match(answer, /Contractual applicability unresolved/);
      assert.match(answer, /is provisional/);
    }
  }
  if (expect === 'conflict') assert.equal(note ?? null, null);
  // Strict financial composition.
  const finance = process.env.AUDIT_FINANCE;          // loads | refused
  if (finance === 'refused') {
    assert.equal(financialLoadError?.name, 'A2AuthorityUnavailable');
  } else {
    assert.equal(financialLoadError, undefined);
    const governed = expect === 'governs' ? amount : null;
    for (const row of financial) {
      assert.equal(row.nte, governed, JSON.stringify(row));
      if (governed === null) {
        assert.equal(row.percent, null);
        assert.ok(row.findings.every((f) => f.rule !== 'FINANCIAL_NTE_EXCEEDED'));
      }
    }
    if (governed !== null) {
      const over = financial.find((row) => row.billed > governed);
      if (over) assert.ok(over.findings.some((f) => f.rule === 'FINANCIAL_NTE_EXCEEDED' && f.decisionEligible));
    }
  }"""
b = b[:i] + assertions + b[j:]
b = b.replace("  'read_contract_ceiling_presentation',\n",
              "  'read_contract_ceiling_presentation',\n  'read_contract_ceiling_qualifications',\n")
b = b.replace("const financial = financialSnapshot ? [100000,130000,60000].map(billed => {",
              "const financial = financialSnapshot ? [100000, 950000].map(billed => {")
assert "[100000, 950000]" in b
(dst / 'e2e-consumer-probe.cjs').write_text(b, encoding='utf-8', newline='\n')
print('ok')
