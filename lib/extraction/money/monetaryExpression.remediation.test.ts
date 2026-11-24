/**
 * V1 authority remediation, Codex audit M-02 / M-03 (TS side of
 * 20261117240000): incomplete monetary tokens are never read as an exact
 * governing ceiling. The database replay remains the authority; these tests
 * pin the producer so it does not propose what the database must refuse.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { readMonetaryExpressionAt } from '@/lib/extraction/money/monetaryExpression';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

function readAt(text: string, digits: string, options = {}) {
  const start = text.indexOf(digits);
  assert.ok(start >= 0, `fixture has ${digits}`);
  return readMonetaryExpressionAt(text, start, start + digits.length, options);
}
const strict = { strictCeiling: true, withholdQualified: true, withholdUnitRate: true };

function producerNte(text: string) {
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText: [{ page_number: 1, text,
    source_method: 'pdf_text', physical_page_mapping_origin: 'extractor_page' }] });
  const span = (ev.claim_spans ?? []).find((s) => s.source_path.join('/') === 'extraction/evidence_v1/structured_fields/nte_amount');
  return { value: (ev.structured_fields as Record<string, unknown>).nte_amount ?? null, span: span ?? null };
}

describe('M-02: currency prefixes are read in any case', () => {
  it('a lower-case foreign prefix is ambiguous', () => {
    assert.equal(readAt('shall not exceed cad$500,000.', '500,000').reason, 'ambiguous_currency');
    assert.equal(readAt('shall not exceed ca$500,000.', '500,000').reason, 'ambiguous_currency');
  });
  it('upper-case prefixes keep their meaning; US$ and a lower-case us$ are dollars', () => {
    assert.equal(readAt('shall not exceed CA$500,000.', '500,000').reason, 'ambiguous_currency');
    assert.equal(readAt('shall not exceed US$500,000.', '500,000').value, 500000);
    assert.equal(readAt('shall not exceed us$500,000.', '500,000').value, 500000);
  });
  it('a glued word that is not a currency prefix is not read as one', () => {
    assert.equal(readAt('Total Due$1,250.00', '1,250.00').value, 1250);
  });
  it('a following foreign code is read in any case', () => {
    assert.equal(readAt('shall not exceed $500,000 cad.', '500,000').reason, 'ambiguous_currency');
  });
});

describe('M-02: unsupported magnitudes and attached letters', () => {
  it('"T" (trillion) is an unsupported magnitude in every reading', () => {
    assert.equal(readAt('not to exceed $1.5T.', '1.5').reason, 'unsupported_magnitude');
    assert.equal(readAt('not to exceed $1.5 tn.', '1.5').reason, 'unsupported_magnitude');
  });
  it('a governing ceiling withholds any other attached letter, USD excepted', () => {
    assert.equal(readAt('not to exceed $500,000X.', '500,000', strict).status, 'withheld');
    assert.equal(readAt('not to exceed $500,000USD.', '500,000', strict).value, 500000);
  });
  it('supported magnitudes are unchanged', () => {
    assert.equal(readAt('not to exceed $2.25M.', '2.25', strict).value, 2250000);
    assert.equal(readAt('not to exceed $750K.', '750', strict).value, 750000);
  });
});

describe('M-02: ranges never read as one ceiling', () => {
  for (const [label, text, digits] of [
    ['en dash, first', 'shall not exceed $10,000–$20,000 pending scope.', '10,000'],
    ['en dash, second', 'shall not exceed $10,000–$20,000 pending scope.', '20,000'],
    ['hyphen', 'shall not exceed $10,000-$20,000.', '10,000'],
    ['to', 'shall not exceed $10,000 to $20,000.', '10,000'],
    ['to, second', 'shall not exceed $10,000 to $20,000.', '20,000'],
    ['between ... and', 'shall not exceed between $10,000 and $20,000.', '10,000'],
    ['between ... and, second', 'shall not exceed between $10,000 and $20,000.', '20,000'],
  ] as const) {
    it(label, () => assert.equal(readAt(text, digits, strict).reason, 'amount_range'));
  }
  it('a single ceiling followed by text is not a range', () => {
    assert.equal(readAt('shall not exceed $10,000 to be paid monthly.', '10,000', strict).value, 10000);
  });
});

describe('M-03: a following percent sign is not an amount', () => {
  it('"%" right after the number withholds as not monetary', () => {
    assert.equal(readAt('retainage not to exceed $5%.', '5').reason, 'not_monetary');
    assert.equal(readAt('retainage not to exceed $5 %.', '5').reason, 'not_monetary');
  });
});

describe('evidence_v1 NTE producer (strict ceiling)', () => {
  for (const text of [
    'Total compensation under this Agreement shall not exceed cad$500,000.',
    'Total compensation under this Agreement shall not exceed $1.5T.',
    'Total compensation under this Agreement shall not exceed $10,000–$20,000 pending scope selection.',
    'Total compensation under this Agreement shall not exceed $10,000 to $20,000.',
  ]) {
    it(`proposes no ceiling: ${text}`, () => {
      const { value, span } = producerNte(text);
      assert.equal(value, null);
      assert.equal(span, null);
    });
  }
  it('control: a plain ceiling is still proposed with its proof', () => {
    const { value, span } = producerNte('The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by both parties.');
    assert.equal(value, 150000);
    assert.ok(span);
  });
});
