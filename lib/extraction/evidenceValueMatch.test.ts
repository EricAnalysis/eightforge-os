import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import {
  collectValueNeedles,
  findEvidenceByValueMatch,
  hasInspectableValue,
} from './evidenceValueMatch';
import type { EvidenceObject } from '@/lib/extraction/types';

function textEvidence(
  id: string,
  documentId: string,
  page: number,
  text: string,
): EvidenceObject {
  return {
    id,
    kind: 'text',
    source_type: 'pdf',
    source_document_id: documentId,
    description: text,
    text,
    location: { page },
    confidence: 0.9,
    weak: false,
  };
}

describe('evidenceValueMatch', () => {
  it('collects needles for currency and plain numbers', () => {
    const needles = collectValueNeedles(2500000);
    assert.ok(needles.some((n) => n.includes('2,500,000') || n.includes('2500000')));
  });

  it('finds evidence by substring of string value', () => {
    const ev = textEvidence('e1', 'doc', 1, 'Contractor: Acme Debris LLC for storm work');
    const hits = findEvidenceByValueMatch([ev], 'Acme Debris LLC');
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.id, 'e1');
  });

  it('skips boolean values', () => {
    const ev = textEvidence('e1', 'doc', 1, 'false alarm');
    assert.equal(findEvidenceByValueMatch([ev], false).length, 0);
  });

  it('reports inspectable string and number, not bare boolean', () => {
    assert.equal(hasInspectableValue('x'), true);
    assert.equal(hasInspectableValue(12), true);
    assert.equal(hasInspectableValue(false), false);
  });

  it('matches a cents amount written with both decimals, but not a different amount', () => {
    const texts = ['Amount: 25.50', 'Total 1,234.50', 'Amount: 25.505', 'Credit: -25.50', 'Amount: 125.50'];
    const evidence = texts.map((text, index) => textEvidence(`c${index}`, 'doc', 1, text));
    assert.deepEqual(findEvidenceByValueMatch(evidence, 25.5).map((hit) => hit.text), ['Amount: 25.50']);
    assert.deepEqual(findEvidenceByValueMatch(evidence, 1234.5).map((hit) => hit.text), ['Total 1,234.50']);
  });

  // FRI independent acceptance (2026-12-06), V1-15: Codex adverse anchors.
  it('a positive value keeps its sign, full token and role', () => {
    const texts = ['Credit: -25.00', 'Date: 2026-01-25', '25th day', 'Amount: 25.50', 'Amount: 25,000',
      'Deduction: (25.00)', 'Due 01/25/2026', 'Credit: -$25.00'];
    const hits = findEvidenceByValueMatch(texts.map((text, index) => textEvidence(`a${index}`, 'doc', 1, text)), 25);
    assert.deepEqual(hits.map((hit) => hit.text), []);
  });

  it('still states the value where it stands alone', () => {
    const texts = ['Amount: 25.00', 'Total $25.00', 'Qty 25 CY'];
    const hits = findEvidenceByValueMatch(texts.map((text, index) => textEvidence(`b${index}`, 'doc', 1, text)), 25);
    assert.equal(hits.length, 3);
  });

  it('a date keeps matching its own ordinal rendering', () => {
    const hits = findEvidenceByValueMatch([textEvidence('d1', 'doc', 1, 'made this 28th day of August, 2025')], '2025-08-28');
    assert.equal(hits.length, 1);
  });
});

