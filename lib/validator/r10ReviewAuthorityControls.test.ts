import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { effectiveReviewedFactForAskDocument } from '@/app/api/ask/document/route';
import type { DocumentFactReviewRow } from '@/lib/documentFactReviews';
import { reviewValueMayApply, sameFactValue } from '@/lib/factReviewAuthority';
import { buildFactsByDocumentId, currentCeilingFact } from './projectValidator';

/**
 * V1 R-10 control matrix (owner decision 2026-11-28): a fact review is not a
 * canonical correction. Valued historical reviews never establish governing
 * authority; an operator correction uses the source-bound correction contract
 * (document_fact_overrides). Review rows are history and are never deleted or
 * converted.
 *
 * Project Truth reads no reviews (see the reader inventory at the end), so for
 * every control the Validator's assembled facts and Ask must show no review
 * value either. Financial decisions consume these facts; the end-to-end
 * financial parity is in projectValidator.categoryRescueParity.test.ts
 * (a review-only run equals the no-decision control).
 */
const CONTRACT = 'doc-contract';
const AMENDMENT = 'doc-amendment';
const SHA = 'a'.repeat(64);

type BuildParams = Parameters<typeof buildFactsByDocumentId>[0];
const document = (id: string, title: string) => ({
  id, project_id: 'project-1', organization_id: 'org-1', title, name: `${id}.pdf`,
  document_type: 'contract', created_at: '2026-11-28T00:00:00Z',
  intelligence_trace: { classification: { family: 'contract' } },
});
const documents = [document(CONTRACT, 'Agreement'), document(AMENDMENT, 'Amendment 1')] as unknown as BuildParams['documents'];

const row = (documentId: string, key: string, value: string | number) => ({
  id: `fact-${documentId}-${key}`, document_id: documentId, field_key: key,
  field_type: typeof value === 'number' ? 'number' : 'text',
  field_value_number: typeof value === 'number' ? value : null,
  field_value_text: typeof value === 'string' ? value : null,
  field_value_date: null, field_value_boolean: null, status: 'active', source: 'evidence_v1',
  created_at: '2026-11-28T00:00:00Z', confidence: 0.9,
});
// The governed (served) machine values.
const factRows = [
  row(CONTRACT, 'contract_date', '2026-01-15'),
  row(CONTRACT, 'contractor_name', 'Acme Debris LLC'),
  row(CONTRACT, 'nte_amount', 833640),
  row(AMENDMENT, 'nte_amount', 900000),
] as unknown as BuildParams['factRows'];

const review = (documentId: string, key: string, status: 'corrected' | 'confirmed', value: unknown,
  extra: Partial<DocumentFactReviewRow> = {}): DocumentFactReviewRow => ({
  id: `review-${documentId}-${key}-${status}-${JSON.stringify(value)}`, organization_id: 'org-1', document_id: documentId,
  field_key: key, review_status: status, reviewed_value_json: value, reviewed_by: 'reviewer-1',
  reviewed_at: '2026-11-28T02:00:00Z', notes: null, reviewed_source_sha256: SHA, ...extra,
});
const correction = (documentId: string, key: string, value: unknown) => ({
  id: `correction-${documentId}-${key}`, organization_id: 'org-1', document_id: documentId, field_key: key,
  value_json: value, raw_value: null, action_type: 'correct', reason: 'operator correction', created_by: 'operator-1',
  created_at: '2026-11-28T03:00:00Z', is_active: true, supersedes_override_id: null, reviewed_source_sha256: SHA,
});

function validator(params: {
  reviews?: DocumentFactReviewRow[];
  corrections?: ReturnType<typeof correction>[];
  guarded?: boolean;
}) {
  const { factsByDocumentId } = buildFactsByDocumentId({
    documents, factRows, legacyRowsByDocumentId: new Map(),
    overrideRows: (params.corrections ?? []) as unknown as BuildParams['overrideRows'],
    reviewRows: params.reviews ?? [],
    injectLegacyBlobFacts: params.guarded === false,
  });
  const facts = (documentId: string, key: string) => (factsByDocumentId.get(documentId) ?? [])
    .filter((fact) => fact.key === key).map((fact) => ({ source: fact.source, value: fact.value }));
  const anyReviewFact = [...factsByDocumentId.values()].flat().some((fact) => fact.source === 'human_review');
  const ceiling = (documentId: string) => {
    const fact = currentCeilingFact(factsByDocumentId, documentId);
    return fact ? { value: Number(fact.value), source: fact.source } : null;
  };
  return { facts, anyReviewFact, ceiling };
}

const askDocument = (key: string, reviews: DocumentFactReviewRow[], corrections: ReturnType<typeof correction>[] = []) =>
  effectiveReviewedFactForAskDocument({
    factKey: key as Parameters<typeof effectiveReviewedFactForAskDocument>[0]['factKey'],
    overrides: corrections as unknown as Parameters<typeof effectiveReviewedFactForAskDocument>[0]['overrides'],
    reviews, anchors: [],
  })?.value ?? null;

const baseline = validator({});

describe('V1 R-10 control matrix: reviews never govern Validator or Ask', () => {
  it.each([true, false])('control 1: a current source-bound correction is effective (guarded=%s)', (guarded) => {
    const run = validator({ guarded, corrections: [correction(CONTRACT, 'contract_date', '2026-02-01')] });
    expect(run.facts(CONTRACT, 'contract_date')).toContainEqual({ source: 'human_override', value: '2026-02-01' });
    // Document Ask has no contract_date key; the same contract for its contractor.
    expect(askDocument('contractor_name', [], [correction(CONTRACT, 'contractor_name', 'Corrected Contractor LLC')]))
      .toBe('Corrected Contractor LLC');
  });

  it.each([true, false])('control 2: a historical corrected review without a correction changes nothing (guarded=%s)', (guarded) => {
    const reviews = [review(CONTRACT, 'contract_date', 'corrected', '2026-03-01')];
    const run = validator({ guarded, reviews });
    expect(run.anyReviewFact).toBe(false);
    expect(run.facts(CONTRACT, 'contract_date')).toEqual(validator({ guarded }).facts(CONTRACT, 'contract_date'));
    expect(askDocument('contractor_name', [review(CONTRACT, 'contractor_name', 'corrected', 'Other Contractor Inc.')])).toBeNull();
  });

  it('control 3: a confirmed review carrying a value is not a correction, whether or not it matches', () => {
    for (const value of ['Other Contractor Inc.', 'Acme Debris LLC']) {
      const reviews = [review(CONTRACT, 'contractor_name', 'confirmed', value)];
      const run = validator({ reviews });
      expect(run.anyReviewFact).toBe(false);
      expect(run.facts(CONTRACT, 'contractor_name')).toEqual(baseline.facts(CONTRACT, 'contractor_name'));
      expect(askDocument('contractor_name', reviews)).toBeNull();
    }
  });

  it('control 4: a stale-source review changes nothing', () => {
    const reviews = [review(CONTRACT, 'contract_date', 'corrected', '2026-03-01', { reviewed_source_sha256: 'b'.repeat(64) })];
    const run = validator({ reviews });
    expect(run.anyReviewFact).toBe(false);
    expect(run.facts(CONTRACT, 'contract_date')).toEqual(baseline.facts(CONTRACT, 'contract_date'));
    expect(askDocument('contractor_name', [review(CONTRACT, 'contractor_name', 'corrected', 'Other Contractor Inc.',
      { reviewed_source_sha256: 'b'.repeat(64) })])).toBeNull();
  });

  it('control 5: a review shadowed by a correction: the correction governs, the review adds nothing', () => {
    const reviews = [review(CONTRACT, 'contract_date', 'corrected', '2026-03-01')];
    const corrections = [correction(CONTRACT, 'contract_date', '2026-02-01')];
    const run = validator({ reviews, corrections });
    expect(run.anyReviewFact).toBe(false);
    expect(run.facts(CONTRACT, 'contract_date')).toContainEqual({ source: 'human_override', value: '2026-02-01' });
    expect(run.facts(CONTRACT, 'contract_date').map((fact) => fact.value)).not.toContain('2026-03-01');
    expect(askDocument('contractor_name', [review(CONTRACT, 'contractor_name', 'corrected', 'Other Contractor Inc.')],
      [correction(CONTRACT, 'contractor_name', 'Corrected Contractor LLC')])).toBe('Corrected Contractor LLC');
  });

  it('control 6: contract date: a corrected review does not replace the governed date', () => {
    const run = validator({ reviews: [review(CONTRACT, 'contract_date', 'corrected', '2025-12-31')] });
    expect(run.facts(CONTRACT, 'contract_date')).toEqual([{ source: 'normalized_row', value: '2026-01-15' }]);
  });

  it('control 7: contractor name: a corrected review does not replace the governed contractor', () => {
    const run = validator({ reviews: [review(CONTRACT, 'contractor_name', 'corrected', 'Other Contractor Inc.')] });
    expect(run.facts(CONTRACT, 'contractor_name')).toEqual([{ source: 'normalized_row', value: 'Acme Debris LLC' }]);
  });

  it.each([true, false])('control 8: contract ceiling: a review never moves the ceiling (guarded=%s)', (guarded) => {
    for (const status of ['corrected', 'confirmed'] as const) {
      const run = validator({ guarded, reviews: [review(CONTRACT, 'nte_amount', status, 999999)] });
      expect(run.ceiling(CONTRACT)).toEqual(validator({ guarded }).ceiling(CONTRACT));
      expect(run.ceiling(CONTRACT)?.value).toBe(833640);
    }
    const corrected = validator({ guarded, corrections: [correction(CONTRACT, 'nte_amount', 840000)] });
    expect(corrected.ceiling(CONTRACT)).toEqual({ value: 840000, source: 'human_override' });
  });

  it('control 9: governing amendment: a review on the amendment does not move its ceiling; a correction does', () => {
    const reviewed = validator({ reviews: [review(AMENDMENT, 'nte_amount', 'corrected', 1_200_000)] });
    expect(reviewed.ceiling(AMENDMENT)).toEqual(baseline.ceiling(AMENDMENT));
    expect(reviewed.ceiling(AMENDMENT)?.value).toBe(900000);
    expect(reviewed.ceiling(CONTRACT)).toEqual(baseline.ceiling(CONTRACT));
    const corrected = validator({ corrections: [correction(AMENDMENT, 'nte_amount', 950000)] });
    expect(corrected.ceiling(AMENDMENT)).toEqual({ value: 950000, source: 'human_override' });
  });

  it('control 10: conflicting historical reviews resolve nothing and select nothing', () => {
    const reviews = [
      review(CONTRACT, 'contractor_name', 'corrected', 'Other Contractor Inc.', { reviewed_at: '2026-11-28T05:00:00Z' }),
      review(CONTRACT, 'contractor_name', 'confirmed', 'Acme Debris LLC', { reviewed_at: '2026-11-28T04:00:00Z' }),
    ];
    const run = validator({ reviews });
    expect(run.anyReviewFact).toBe(false);
    expect(run.facts(CONTRACT, 'contractor_name')).toEqual(baseline.facts(CONTRACT, 'contractor_name'));
    expect(askDocument('contractor_name', reviews)).toBeNull();
  });
});

describe('V1 R-10 shared rule (display and Ask general retrieval)', () => {
  it('a confirmation only re-affirms a value every observation already has', () => {
    expect(reviewValueMayApply({ reviewStatus: 'confirmed', reviewedValue: 833640, machineValues: ['$833,640'] })).toBe(true);
    expect(reviewValueMayApply({ reviewStatus: 'confirmed', reviewedValue: 833640, machineValues: [833640, 900000] })).toBe(false);
    expect(reviewValueMayApply({ reviewStatus: 'confirmed', reviewedValue: 833640, machineValues: [] })).toBe(false);
    expect(reviewValueMayApply({ reviewStatus: 'confirmed', reviewedValue: null, machineValues: [833640] })).toBe(false);
    expect(reviewValueMayApply({ reviewStatus: 'corrected', reviewedValue: 833640, machineValues: [833640] })).toBe(false);
    expect(reviewValueMayApply({ reviewStatus: 'needs_followup', reviewedValue: 833640, machineValues: [833640] })).toBe(false);
  });

  it('compares values across their JSON and display forms, without coercing text', () => {
    expect(sameFactValue('$1,200,000.00', 1_200_000)).toBe(true);
    expect(sameFactValue(' Acme Debris LLC ', 'Acme Debris LLC')).toBe(true);
    expect(sameFactValue('1.5 million', 1.5)).toBe(false);
    expect(sameFactValue(null, null)).toBe(false);
  });
});

/**
 * Tripwire: every runtime reader of document_fact_reviews, and where it applies
 * this rule. A new reader must be added here deliberately.
 */
describe('V1 R-10 review reader inventory', () => {
  const root = path.resolve(__dirname, '../..');
  const readers: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const full = path.join(directory, name);
      if (statSync(full).isDirectory()) {
        if (name === 'node_modules' || name === '__tests__') continue;
        walk(full);
      } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|postgrest)\./.test(name)
        && readFileSync(full, 'utf8').includes(`from('document_fact_reviews')`)) {
        readers.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  };
  for (const top of ['app', 'lib', 'components']) walk(path.join(root, top));

  it('matches the audited set (Project Truth is not a reader)', () => {
    expect(readers.sort()).toEqual([
      'app/api/ask/document/route.ts', // effectiveReviewedFactForAskDocument: corrections only
      'app/api/documents/[id]/facts/review/route.ts', // the review writer (history)
      'app/api/documents/[id]/route.ts', // document view model: unapplied review note
      'lib/ask/retrieval.ts', // reviewValueMayApply; only corrections resolve conflicts
      'lib/validator/projectValidator.ts', // loaded for history only; no review facts
    ]);
  });
});
