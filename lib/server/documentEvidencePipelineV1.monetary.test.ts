import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { buildEvidenceV1, type DocumentEvidenceV1 } from './documentEvidencePipelineV1';
import { applyClaimSpanTransform, type ClaimSpan } from '@/lib/extraction/claimEvidence/claimSpans';

/**
 * F-3 at the A2-verified source: evidence_v1.structured_fields.nte_amount and
 * its located claim proof. A proof is emitted only when the closed `decimal`
 * transform replays the stored value from the captured text; a scaled
 * expression keeps its correct value but is withheld from verification.
 */

const NTE_PATH = ['extraction', 'evidence_v1', 'structured_fields', 'nte_amount'];

function evidence(...pages: string[]): DocumentEvidenceV1 {
  return buildEvidenceV1({
    documentTypeHint: 'contract',
    pageText: pages.map((text, index) => ({ page_number: index + 1, text, source_method: 'pdf_text' as const })),
  });
}

function nte(e: DocumentEvidenceV1): unknown {
  return e.structured_fields.nte_amount;
}

function nteSpan(e: DocumentEvidenceV1): ClaimSpan | null {
  return (e.claim_spans ?? []).find((span) =>
    JSON.stringify((span as ClaimSpan).source_path) === JSON.stringify(NTE_PATH)) as ClaimSpan | undefined ?? null;
}

function nteWithholding(e: DocumentEvidenceV1): string | null {
  return (e.claim_withholdings ?? []).find((w) =>
    JSON.stringify(w.source_path) === JSON.stringify(NTE_PATH))?.reason ?? null;
}

describe('evidence_v1 nte_amount monetary integrity (F-3)', () => {
  it('"$1,500,000" keeps its exact value and a replayable proof (unchanged)', () => {
    const e = evidence('The total contract amount shall not exceed $1,500,000 for all work.');
    assert.equal(nte(e), 1500000);
    const span = nteSpan(e);
    assert.ok(span);
    assert.equal(applyClaimSpanTransform('decimal', span.quote.slice(span.capture_start, span.capture_end)), 1500000);
    assert.equal(e.monetary_expressions_v1, undefined);
  });

  it('"$1.5 million" is 1,500,000, never 1.5, and is withheld from verification', () => {
    const e = evidence('The not-to-exceed amount of this Agreement is $1.5 million.');
    assert.equal(nte(e), 1500000);
    assert.equal(nteSpan(e), null);
    assert.equal(nteWithholding(e), 'claim_derived_value_unsupported');
    assert.equal(e.monetary_expressions_v1?.[0]?.expression, '$1.5 million');
    assert.equal(e.monetary_expressions_v1?.[0]?.status, 'scaled');
  });

  it('"$750 thousand" and "$2.25M" scale deterministically', () => {
    assert.equal(nte(evidence('Compensation shall not exceed $750 thousand.')), 750000);
    assert.equal(nte(evidence('Compensation shall not exceed $2.25M.')), 2250000);
  });

  it('a truncated expression is withheld, not partially read', () => {
    const e = evidence('Compensation shall not exceed $1.505 million.');
    assert.equal(nte(e), null);
    assert.equal(nteSpan(e), null);
    assert.equal(e.monetary_expressions_v1?.[0]?.reason, 'truncated_number');
  });

  it('an ambiguous currency is withheld', () => {
    assert.equal(nte(evidence('Compensation shall not exceed CA$1,500,000.')), null);
  });

  it('conflicting ceilings are withheld with a diagnostic', () => {
    const e = evidence('The contract shall not exceed $1,000,000. Notwithstanding, payments shall not exceed $1,500,000.');
    assert.equal(nte(e), null);
    assert.equal(nteSpan(e), null);
    assert.equal(e.monetary_expressions_v1?.some((d) => d.reason === 'conflicting_amounts'), true);
  });

  it('the same ceiling stated twice is not a conflict', () => {
    const e = evidence('shall not exceed $1,000,000. In no event shall payments not exceed $1,000,000.');
    assert.equal(nte(e), 1000000);
    assert.ok(nteSpan(e));
  });

  it('a proposed amount is not read as the ceiling', () => {
    const e = evidence('The proposed not-to-exceed amount is $1.5 million pending council approval.');
    assert.equal(nte(e), null);
    assert.deepEqual(e.monetary_expressions_v1?.[0]?.qualifiers, ['proposed']);
  });

  it('an unrelated per-unit rate is not the contract ceiling', () => {
    const only = evidence('Hauling rates shall not exceed $25.00 per hour.');
    assert.equal(nte(only), null);
    const both = evidence('Hauling rates shall not exceed $25.00 per hour. The contract shall not exceed $900,000.');
    assert.equal(nte(both), 900000);
    const span = nteSpan(both);
    assert.ok(span);
    assert.equal(span.quote.slice(span.capture_start, span.capture_end), '900,000');
  });

  it('correspondence stating a changed ceiling keeps the qualifier; extraction is not authority', () => {
    const e = evidence('At the direction of the Mayor, the City will increase the not-to-exceed amount to $1.5 million in Section 3.1.');
    assert.equal(nte(e), 1500000);
    assert.equal(nteSpan(e), null);
    assert.deepEqual(e.monetary_expressions_v1?.[0]?.qualifiers, ['change_statement']);
  });
});
