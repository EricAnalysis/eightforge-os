/**
 * V1 final closure, Codex re-audit M-02 / M-03 (TS side of
 * 20261117250000_gate3_semantic_closure). The monetary capture is read as one
 * complete token with explicit grouping, sign, currency, magnitude and unit
 * boundaries, and competing ceilings are classified before comparison. The
 * database replay (scripts/sql/verify-gate3-semantic-closure.sql) remains the
 * authority; these vectors pin the producer so it does not propose what the
 * database must refuse.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { readMonetaryExpressionAt } from '@/lib/extraction/money/monetaryExpression';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

const strict = { strictCeiling: true, withholdQualified: true, withholdUnitRate: true };
const TC = 'Total compensation under this Agreement shall not exceed';

function readAfterKeyword(text: string, options: Record<string, unknown> = strict) {
  const m = /\$\s*(\d[\d,]*(?:\.\d{1,2})?)/.exec(text);
  assert.ok(m, `fixture has an amount: ${text}`);
  const start = m.index + m[0].length - m[1]!.length;
  return readMonetaryExpressionAt(text, start, start + m[1]!.length, options);
}

function producerNte(pages: string[]) {
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText: pages.map((text, i) => ({
    page_number: i + 1, text, source_method: 'pdf_text' as const, physical_page_mapping_origin: 'extractor_page' as const })) });
  const span = (ev.claim_spans ?? []).find((s) => s.source_path.join('/') === 'extraction/evidence_v1/structured_fields/nte_amount');
  const withheld = (ev.claim_withholdings ?? []).find((w) => w.source_path.join('/') === 'extraction/evidence_v1/structured_fields/nte_amount');
  return { value: (ev.structured_fields as Record<string, unknown>).nte_amount ?? null, span: span ?? null, withheld: withheld?.reason ?? null };
}

describe('closure M-02: a digit group never ends at a separator', () => {
  for (const [label, amount] of [
    ['plain space', '$500 000'],
    ['no-break space', '$500 000'],
    ['narrow no-break space', '$500 000'],
    ['thin space', '$500 000'],
    ['apostrophe', "$500'000"],
    ['millions in spaced groups', '$1 500 000'],
  ] as const) {
    it(`${label}: ${JSON.stringify(amount)} is a malformed group, never 500`, () => {
      const r = readAfterKeyword(`${TC} ${amount}.`);
      assert.equal(r.status, 'withheld');
      assert.equal(r.reason, 'malformed_grouping');
      assert.equal(r.value, null);
    });
  }
  it('a decimal amount followed by a spaced number is not a group (invoice columns)', () => {
    assert.equal(readAfterKeyword('Total $1,234.56 100 units', {}).value, 1234.56);
  });
});

describe('closure M-02: signs are part of the token', () => {
  for (const amount of ['−$500,000', '-$500,000', '+$500,000', '-US$500,000']) {
    it(`${JSON.stringify(amount)} is a signed amount in every reading`, () => {
      assert.equal(readAfterKeyword(`${TC} ${amount}.`, {}).reason, 'signed_amount');
      assert.equal(readAfterKeyword(`${TC} ${amount}.`).reason, 'signed_amount');
    });
  }
  it('an accounting parenthesis withholds a governing ceiling', () => {
    assert.equal(readAfterKeyword(`${TC} ($500,000).`).reason, 'signed_amount');
  });
  it('a restatement of an amount written in words is not a sign', () => {
    assert.equal(readAfterKeyword(`${TC} Five Hundred Thousand Dollars ($500,000).`).value, 500000);
  });
  it('a hyphen between two amounts stays a range, not a sign', () => {
    assert.equal(readAfterKeyword(`${TC} $10,000-$20,000.`).reason, 'amount_range');
  });
  it('a parenthesised label amount outside a ceiling reading is unchanged', () => {
    assert.equal(readAfterKeyword('Estimated Liability ($100,000,000.00)', {}).value, 100000000);
  });
});

describe('closure M-02: currency is explicit', () => {
  for (const amount of ['CAD $500,000', 'cad $500,000', 'euro $500,000', 'chf$500,000', 'CHF$500,000',
    '$500,000 SEK', '$500,000 sek', '$500,000 euros', '$500,000USD0', '$500,000 USD0']) {
    it(`${JSON.stringify(amount)} is ambiguous`, () => {
      const r = readAfterKeyword(`${TC} ${amount}.`);
      assert.equal(r.status, 'withheld');
      assert.equal(r.value, null);
    });
  }
  for (const [amount, value] of [['US$500,000', 500000], ['$500,000 USD', 500000], ['$500,000USD', 500000]] as const) {
    it(`${JSON.stringify(amount)} stays a dollar amount`, () => {
      assert.equal(readAfterKeyword(`${TC} ${amount}.`).value, value);
    });
  }
  it('a glued word that is not a currency stays unread as one', () => {
    assert.equal(readAfterKeyword('Total Due$1,250.00', {}).value, 1250);
  });
});

describe('closure M-02: magnitude and unit boundaries', () => {
  for (const amount of ['$1.5 T', '$1.5 M', '$1.5 B', '$1.5 k', '$1.5T']) {
    it(`${JSON.stringify(amount)} is an unsupported magnitude`, () => {
      assert.equal(readAfterKeyword(`${TC} ${amount}.`).reason, 'unsupported_magnitude');
    });
  }
  for (const [amount, value] of [['$1.5 million', 1500000], ['$1.5M', 1500000], ['$750K', 750000]] as const) {
    it(`${JSON.stringify(amount)} stays a supported scaled amount`, () => {
      const r = readAfterKeyword(`${TC} ${amount}.`);
      assert.equal(r.status, 'scaled');
      assert.equal(r.value, value);
    });
  }
  for (const amount of ['$500 a cubic yard', '$500/unit', '$500 an acre', '$500,000 annually', '$5,000 monthly']) {
    it(`${JSON.stringify(amount)} is a unit rate`, () => {
      assert.equal(readAfterKeyword(`${TC} ${amount}.`).reason, 'unit_rate');
    });
  }
  it('a ceiling followed by "to be paid monthly" is not a unit rate', () => {
    assert.equal(readAfterKeyword('shall not exceed $10,000 to be paid monthly.').value, 10000);
  });
});

describe('closure M-02: the evidence_v1 NTE producer proposes no proof for an incomplete token', () => {
  for (const amount of ['$500 000', '$500 000', '$500 000', '$500 000', "$500'000", '−$500,000',
    '-$500,000', '($500,000)', 'CAD $500,000', 'cad $500,000', 'euro $500,000', 'chf$500,000', '$500,000 SEK',
    '$500,000USD0', '$1.5 T', '$500 a cubic yard', '$500/unit']) {
    it(JSON.stringify(amount), () => {
      const { value, span } = producerNte([`${TC} ${amount}.`]);
      assert.equal(value, null);
      assert.equal(span, null);
    });
  }
  for (const [amount, value] of [['$500,000', 500000], ['$500000', 500000], ['$500.00', 500], ['$1,500,000.00', 1500000]] as const) {
    it(`control ${JSON.stringify(amount)} is proposed with its proof`, () => {
      const r = producerNte([`${TC} ${amount}.`]);
      assert.equal(r.value, value);
      assert.ok(r.span);
    });
  }
  for (const [amount, value] of [['$1.5 million', 1500000], ['$1.5M', 1500000], ['$750K', 750000]] as const) {
    it(`control ${JSON.stringify(amount)} stays scaled and unreplayable`, () => {
      const r = producerNte([`${TC} ${amount}.`]);
      assert.equal(r.value, value);
      assert.equal(r.span, null);
      assert.equal(r.withheld, 'claim_derived_value_unsupported');
    });
  }
});

describe('closure M-03: competing ceilings are classified before comparison', () => {
  for (const [label, second] of [
    ['limited to', 'The compensation under this Agreement is limited to $600,000.'],
    ['capped at, including all expenses', 'The contract sum is capped at $600,000 including all expenses.'],
    ['capped at', 'The contract sum is capped at $600,000.'],
    ['owner pays no more than', 'The Owner shall pay no more than $600,000.'],
    ['pronoun subject', 'It is capped at $600,000.'],
    ['bare not to exceed', 'Not to exceed $600,000.'],
  ] as const) {
    it(`a second compensation ceiling (${label}) withholds the first`, () => {
      const r = producerNte([`${TC} $500,000.`, second]);
      assert.equal(r.value, null);
      assert.equal(r.span, null);
    });
  }
  for (const [label, second] of [
    ['an unrelated equipment rental cap', 'Equipment rental is capped at $600,000.'],
    ['a page-two statutory penalty', 'Separate statutory penalty not to exceed $10,000.'],
    ['a bid response limit', 'Bid responses may propose compensation not to exceed $10,000.'],
    ['an agreeing repeat', 'In no event shall total payments under this Agreement exceed (NTE) $500,000.00.'],
  ] as const) {
    it(`${label} does not suppress a valid ceiling`, () => {
      const r = producerNte([`${TC} $500,000.`, second]);
      assert.equal(r.value, 500000);
      assert.ok(r.span);
    });
  }
});
