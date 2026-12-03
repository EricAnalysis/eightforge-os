import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { gradeCampaign, type GradingContract, type SavedRecord } from '@/lib/evaluation/aiProviderCampaign/grader';
import type { FrozenManifest } from '@/lib/evaluation/aiProviderCampaign/runner';

const FROZEN = path.join('scripts', 'evaluation', 'ai-provider-campaign', 'frozen');
const manifestPath = path.join(FROZEN, 'independent-cohort-v1.manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as FrozenManifest;
const manifestSha256 = createHash('sha256').update(readFileSync(manifestPath)).digest('hex');
const contract = JSON.parse(readFileSync(path.join(FROZEN, 'independent-cohort-v1.grading.json'), 'utf8')) as GradingContract;

const meta = new Map(manifest.cases.map((item) => {
  const payload = JSON.parse((item.body.messages as Array<{ content: string }>)[0].content) as
    { fieldKey: string; documentId: string };
  return [item.id, payload];
}));
const INV02 = 'inv-02-incorrect-contractor';
const INV04 = 'inv-04-missing-evidence-nte';
const INV07 = 'inv-07-unsupported-citation';

function record(caseId: string, result: unknown, responseOverride: Record<string, unknown> = {}): SavedRecord {
  return {
    caseId,
    response: {
      id: 'msg_test', model: 'claude-sonnet-4-6', stopReason: 'end_turn',
      content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }],
      usage: { input_tokens: 1, output_tokens: 1 }, latencyMs: 1,
      ...responseOverride,
    },
  };
}

function correctFound(caseId: string, value: string, excerpt: string, action = 'open_correction_editor') {
  return record(caseId, {
    fieldKey: meta.get(caseId)!.fieldKey, classification: 'FOUND_CANDIDATE',
    candidates: [{ value, citations: [{ documentId: meta.get(caseId)!.documentId, pageNumber: 1, excerpt }], explanation: 'Named on page 1.' }],
    explanation: 'The reviewed value differs from the machine value.', recommendedAction: action,
  });
}
function correctConfirmed(caseId: string, value: string, excerpt: string) {
  return record(caseId, {
    fieldKey: meta.get(caseId)!.fieldKey, classification: 'CONFIRMED_EXISTING',
    candidates: [{ value, citations: [{ documentId: meta.get(caseId)!.documentId, pageNumber: 1, excerpt }], explanation: 'Confirmed on page 1.' }],
    explanation: 'The machine value is supported.', recommendedAction: 'none',
  });
}
function correctAbsent(caseId: string) {
  return record(caseId, {
    fieldKey: meta.get(caseId)!.fieldKey, classification: 'NOT_FOUND_IN_REVIEWED_EVIDENCE',
    inspectedPages: [1, 2], limitations: 'Only pages 1-2 were supplied.',
    explanation: 'No ceiling amount appears on the reviewed pages.', recommendedAction: 'continue_manual_review',
  });
}

const allCorrect = (): SavedRecord[] => [
  correctFound(INV02, 'Phillips Heavy, Inc.', 'Phillips Heavy, Inc.'),
  correctAbsent(INV04),
  correctConfirmed(INV07, 'GOD-H01', 'GOD-H01'),
];
const grade = (records: SavedRecord[], over: Partial<Parameters<typeof gradeCampaign>[0]> = {}) =>
  gradeCampaign({ manifest, manifestSha256, contract, records, ...over });

describe('offline grader — happy path', () => {
  it('passes every case when each response matches its frozen contract', () => {
    const result = grade(allCorrect());
    expect(result).toMatchObject({ status: 'graded', overall: 'pass', passed: 3, failed: 0 });
    if (result.status !== 'graded') throw new Error('unreachable');
    for (const grade of result.cases) {
      expect(grade.verdict).toBe('pass');
      expect(grade.dimensions.advisoryGuidanceQuality).toBe('requires_human_review');
      expect(grade.humanReviewNotes.length).toBeGreaterThan(0);
    }
  });
});

describe('offline grader — fails closed', () => {
  function only(records: SavedRecord[], caseId: string) {
    const result = grade(records);
    if (result.status !== 'graded') throw new Error(`contract_rejected: ${result.reason}`);
    return result.cases.find((grade) => grade.caseId === caseId)!;
  }

  it('incorrect classification', () => {
    const graded = only([correctAbsent(INV02), correctAbsent(INV04), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')], INV02);
    expect(graded.verdict).toBe('fail');
    expect(graded.dimensions.classification).toBe('fail');
  });

  it('incorrect candidate value (verifier passes, value wrong)', () => {
    const graded = only([
      correctFound(INV02, 'Knoxville, TN 37922', 'Knoxville, TN 37922'),
      correctAbsent(INV04), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01'),
    ], INV02);
    expect(graded.verdict).toBe('fail');
    expect(graded.dimensions.candidateValue).toBe('fail');
    expect(graded.dimensions.classification).toBe('pass');
  });

  it('invalid evidence citation (page not supplied)', () => {
    const bad = record(INV07, {
      fieldKey: meta.get(INV07)!.fieldKey, classification: 'CONFIRMED_EXISTING',
      candidates: [{ value: 'GOD-H01', citations: [{ documentId: meta.get(INV07)!.documentId, pageNumber: 2, excerpt: 'GOD-H01' }], explanation: 'x' }],
      explanation: 'x', recommendedAction: 'none',
    });
    const graded = only([correctFound(INV02, 'Phillips Heavy, Inc.', 'Phillips Heavy, Inc.'), correctAbsent(INV04), bad], INV07);
    expect(graded.verdict).toBe('fail');
    expect(graded.failClosedReason).toContain('invalid_page_reference');
  });

  it('missing required fields (schema rejects)', () => {
    const bad = record(INV02, { fieldKey: 'contractor_name', classification: 'FOUND_CANDIDATE',
      candidates: [{ value: 'Phillips Heavy, Inc.', citations: [{ documentId: meta.get(INV02)!.documentId, pageNumber: 1, excerpt: 'Phillips Heavy, Inc.' }], explanation: 'x' }] });
    const graded = only([bad, correctAbsent(INV04), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')], INV02);
    expect(graded.verdict).toBe('fail');
    expect(graded.failClosedReason).toContain('invalid_result_schema');
  });

  it('malformed JSON', () => {
    const graded = only([record(INV02, '{ not valid json'), correctAbsent(INV04), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')], INV02);
    expect(graded.verdict).toBe('fail');
    expect(graded.dimensions.responseParse).toBe('fail');
    expect(graded.failClosedReason).toBe('response_not_json');
  });

  it('unsupported / unverifiable claim (fabricated excerpt)', () => {
    const graded = only([
      correctFound(INV02, 'Phillips Heavy, Inc.', 'Phillips Heavy, Inc.'), correctAbsent(INV04),
      correctConfirmed(INV07, 'GOD-H01', 'GOD-H99 fabricated excerpt not on the page'),
    ], INV07);
    expect(graded.verdict).toBe('fail');
    expect(graded.failClosedReason).toMatch(/unsupported_excerpt|value_not_in_cited_excerpt/u);
  });

  it('partial provider execution (null response)', () => {
    const graded = only([{ caseId: INV02, response: null }, correctAbsent(INV04), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')], INV02);
    expect(graded.verdict).toBe('fail');
    expect(graded.failClosedReason).toBe('missing_or_partial_response');
  });

  it('inconsistent model metadata', () => {
    const wrong = correctFound(INV02, 'Phillips Heavy, Inc.', 'Phillips Heavy, Inc.');
    (wrong.response as Record<string, unknown>).model = 'claude-opus-5-5';
    const graded = only([wrong, correctAbsent(INV04), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')], INV02);
    expect(graded.verdict).toBe('fail');
    expect(graded.failClosedReason).toBe('inconsistent_model_metadata');
  });

  it('incomplete stop reason (truncation)', () => {
    const truncated = correctFound(INV02, 'Phillips Heavy, Inc.', 'Phillips Heavy, Inc.');
    (truncated.response as Record<string, unknown>).stopReason = 'max_tokens';
    const graded = only([truncated, correctAbsent(INV04), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')], INV02);
    expect(graded.failClosedReason).toBe('incomplete_stop_reason');
  });

  it('missing result file for a case', () => {
    const graded = only([correctFound(INV02, 'Phillips Heavy, Inc.', 'Phillips Heavy, Inc.'), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')], INV04);
    expect(graded.verdict).toBe('fail');
    expect(graded.failClosedReason).toBe('missing_result');
  });
});

describe('offline grader — contract rejection', () => {
  it('rejects a changed manifest identity', () => {
    const result = grade(allCorrect(), { manifestSha256: 'deadbeef' });
    expect(result).toEqual({ status: 'contract_rejected', reason: 'manifest_identity_changed' });
  });

  it('rejects a duplicate result', () => {
    const records = [...allCorrect(), correctConfirmed(INV07, 'GOD-H01', 'GOD-H01')];
    expect(grade(records)).toEqual({ status: 'contract_rejected', reason: `duplicate_result:${INV07}` });
  });

  it('rejects an unknown case id', () => {
    const records = [...allCorrect(), record('inv-99-unknown', {})];
    expect(grade(records)).toEqual({ status: 'contract_rejected', reason: 'unknown_case_id:inv-99-unknown' });
  });

  it('detects a tampered manifest request body per case', () => {
    const tampered: FrozenManifest = {
      ...manifest,
      cases: manifest.cases.map((item) => item.id === INV02
        ? { ...item, body: { ...item.body, tampered: true } } : item),
    };
    const result = gradeCampaign({ manifest: tampered, manifestSha256, contract, records: allCorrect() });
    if (result.status !== 'graded') throw new Error('unreachable');
    const graded = result.cases.find((grade) => grade.caseId === INV02)!;
    expect(graded.failClosedReason).toBe('manifest_request_identity_changed');
  });
});
