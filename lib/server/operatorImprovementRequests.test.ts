import { describe, expect, it } from 'vitest';

import { hashCanonical, sha256Hex } from '@/lib/extraction/domain/hash';
import {
  OPERATOR_IMPROVEMENT_DISCLOSURE_FUNCTION,
  OPERATOR_IMPROVEMENT_SUBMIT_FUNCTION,
  buildOperatorImprovementPayload,
  normalizeDocumentIds,
  submitOperatorImprovementRequest,
  type OperatorImprovementWriteClient,
} from '@/lib/server/operatorImprovementRequests';

const ORG = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const PROJECT = '44444444-4444-4444-8444-444444444444';
const KEY = '55555555-5555-4555-8555-555555555555';
const REQUEST = '66666666-6666-4666-8666-666666666666';
const SUBMISSION = '77777777-7777-4777-8777-777777777777';
const DOC_A = 'a1111111-1111-4111-8111-111111111111';
const DOC_B = 'b2222222-2222-4222-8222-222222222222';
const DISCLOSURE = '88888888-8888-4888-8888-888888888888';
const SHARE_TEXT = 'The rate on one priced page reads one dollar high against the scan.';

type Row = Record<string, unknown>;
function makeAdmin(options: {
  existingRequest?: Row[];
  existingSubmission?: Row[];
  rpc?: { data: unknown; error: { code?: string; message?: string } | null };
  disclosureRpc?: { data: unknown; error: { code?: string; message?: string } | null };
} = {}) {
  const calls = {
    rpc: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    selects: [] as Array<{ table: string; filters: Array<[string, unknown]> }>,
  };
  const admin = {
    from(table: string) {
      return {
        select() {
          const filters: Array<[string, unknown]> = [];
          calls.selects.push({ table, filters });
          const query = {
            eq(column: string, value: unknown) { filters.push([column, value]); return query; },
            limit(count: number) {
              const source = table === 'improvement_conversation_requests' ? options.existingRequest
                : table === 'improvement_signal_submissions' ? options.existingSubmission : [];
              return Promise.resolve({ data: (source ?? []).slice(0, count), error: null });
            },
            then(resolve: (value: { data: Row[]; error: null }) => unknown) {
              return Promise.resolve(resolve({ data: [], error: null }));
            },
          };
          return query;
        },
      };
    },
    rpc(fn: string, args: Record<string, unknown>) {
      calls.rpc.push({ fn, args });
      if (fn === OPERATOR_IMPROVEMENT_DISCLOSURE_FUNCTION) {
        return Promise.resolve(options.disclosureRpc ?? {
          data: [{ disclosure_id: DISCLOSURE, approved_text_digest_sha256: sha256Hex(SHARE_TEXT), inserted: true }], error: null,
        });
      }
      return Promise.resolve(options.rpc ?? {
        data: [{ request_id: REQUEST, submission_id: SUBMISSION, inserted: true }], error: null,
      });
    },
  } as unknown as OperatorImprovementWriteClient;
  return { admin, calls };
}

const validInput = {
  organizationId: ORG, actorId: ACTOR, projectId: PROJECT,
  statement: 'The rate on page 10 reads $56 but the scan shows $55.',
  requestKind: 'defect' as const, idempotencyKey: KEY,
};

describe('normalizeDocumentIds / buildOperatorImprovementPayload', () => {
  it('deduplicates, lowercases and sorts document ids', () => {
    expect(normalizeDocumentIds([DOC_B, DOC_A.toUpperCase(), DOC_A])).toEqual([DOC_A, DOC_B]);
    expect(normalizeDocumentIds(undefined)).toEqual([]);
  });

  it('builds the exact text-free projection the SQL function re-derives', () => {
    const payload = buildOperatorImprovementPayload({
      requestId: REQUEST, requestKind: 'enhancement', statement: 'Add a CSV export.', documentIds: [DOC_A, DOC_B],
    });
    expect(payload).toEqual({
      schemaVersion: 'operator_improvement_v1',
      signalKind: 'operator_reported_improvement',
      code: 'operator_reported_improvement',
      requestId: REQUEST,
      requestKind: 'enhancement',
      statementDigestSha256: sha256Hex('Add a CSV export.'),
      evidenceRefs: [`sha256:${sha256Hex(DOC_A)}`, `sha256:${sha256Hex(DOC_B)}`],
    });
    expect(Object.keys(payload)).toHaveLength(7);
  });
});

describe('submitOperatorImprovementRequest', () => {
  it('rejects invalid input without touching the database', async () => {
    const { admin, calls } = makeAdmin();
    for (const bad of [
      { ...validInput, statement: '   ' },
      { ...validInput, statement: 'x'.repeat(2001) },
      { ...validInput, requestKind: 'bug' },
      { ...validInput, idempotencyKey: 'not-a-uuid' },
      { ...validInput, documentIds: Array.from({ length: 11 }, () => DOC_A) },
    ]) {
      expect(await submitOperatorImprovementRequest(bad, { admin })).toEqual({ status: 'invalid_input' });
    }
    expect(calls.rpc).toHaveLength(0);
  });

  it('returns not_configured when no admin client is available', async () => {
    expect(await submitOperatorImprovementRequest(validInput, { admin: null })).toEqual({ status: 'not_configured' });
  });

  it('surfaces an identical prior request without submitting again', async () => {
    const digest = sha256Hex(validInput.statement);
    const { admin, calls } = makeAdmin({
      existingRequest: [{ id: REQUEST }],
      existingSubmission: [{ id: SUBMISSION }],
    });
    const result = await submitOperatorImprovementRequest(validInput, { admin });
    expect(result).toEqual({ status: 'already_submitted', requestId: REQUEST, submissionId: SUBMISSION, statementDigestSha256: digest, disclosure: null });
    expect(calls.rpc).toHaveLength(0);
    expect(calls.selects[0]?.filters).toContainEqual(['statement_digest_sha256', digest]);
  });

  it('submits via the SQL function with a re-derivable payload', async () => {
    const { admin, calls } = makeAdmin();
    const result = await submitOperatorImprovementRequest(
      { ...validInput, documentIds: [DOC_B, DOC_A] },
      { admin, newRequestId: () => REQUEST, newSubmissionId: () => SUBMISSION },
    );
    expect(result).toEqual({ status: 'submitted', requestId: REQUEST, submissionId: SUBMISSION, statementDigestSha256: sha256Hex(validInput.statement), disclosure: null });
    expect(calls.rpc).toHaveLength(1);
    const { fn, args } = calls.rpc[0];
    expect(fn).toBe(OPERATOR_IMPROVEMENT_SUBMIT_FUNCTION);
    expect(args.p_document_ids).toEqual([DOC_A, DOC_B]);
    expect(args.p_statement).toBe(validInput.statement);
    expect(args.p_request_id).toBe(REQUEST);
    expect(args.p_payload).toEqual(buildOperatorImprovementPayload({
      requestId: REQUEST, requestKind: 'defect', statement: validInput.statement, documentIds: [DOC_A, DOC_B],
    }));
    expect(args.p_payload_digest_sha256).toBe(hashCanonical(args.p_payload));
  });

  it('maps an idempotent replay to already_submitted', async () => {
    const { admin } = makeAdmin({ rpc: { data: [{ request_id: REQUEST, submission_id: SUBMISSION, inserted: false }], error: null } });
    const result = await submitOperatorImprovementRequest(validInput, { admin });
    expect(result).toMatchObject({ status: 'already_submitted', requestId: REQUEST, submissionId: SUBMISSION });
  });

  it.each([
    ['42501', 'scope_unavailable'],
    ['22023', 'invalid_input'],
    ['23505', 'replay_conflict'],
    ['55000', 'retryable'],
  ] as const)('maps SQLSTATE %s to %s', async (code, status) => {
    const { admin } = makeAdmin({ rpc: { data: null, error: { code } } });
    expect(await submitOperatorImprovementRequest(validInput, { admin })).toEqual({ status });
  });

  it('fails closed on an unexpected error', async () => {
    const { admin } = makeAdmin({ rpc: { data: null, error: { code: 'XX000', message: 'boom' } } });
    expect(await submitOperatorImprovementRequest(validInput, { admin })).toEqual({ status: 'persist_failed', reason: 'boom' });
  });

  it('fails closed on a malformed acknowledgement', async () => {
    const { admin } = makeAdmin({ rpc: { data: [{ request_id: REQUEST }], error: null } });
    expect(await submitOperatorImprovementRequest(validInput, { admin })).toEqual({ status: 'persist_failed', reason: 'submit_acknowledgement_invalid' });
  });
});

describe('customer-approved shareable proposal (G-5)', () => {
  const disclosure = { approvedText: SHARE_TEXT, approvedTextDigestSha256: sha256Hex(SHARE_TEXT) };

  it('approves the exact proposal through its sole writer after the durable submission, and never echoes text', async () => {
    const { admin, calls } = makeAdmin();
    const result = await submitOperatorImprovementRequest({ ...validInput, disclosure },
      { admin, newRequestId: () => REQUEST, newSubmissionId: () => SUBMISSION, newDisclosureId: () => DISCLOSURE });
    expect(result).toEqual({ status: 'submitted', requestId: REQUEST, submissionId: SUBMISSION,
      statementDigestSha256: sha256Hex(validInput.statement),
      disclosure: { status: 'approved', disclosureId: DISCLOSURE, approvedTextDigestSha256: sha256Hex(SHARE_TEXT) } });
    expect(calls.rpc.map((call) => call.fn)).toEqual([OPERATOR_IMPROVEMENT_SUBMIT_FUNCTION, OPERATOR_IMPROVEMENT_DISCLOSURE_FUNCTION]);
    expect(calls.rpc[1].args).toEqual({ p_organization_id: ORG, p_actor_id: ACTOR, p_request_id: REQUEST,
      p_disclosure_id: DISCLOSURE, p_approved_text: SHARE_TEXT, p_approved_text_digest_sha256: sha256Hex(SHARE_TEXT) });
    // The outward payload is unchanged: still text-free, no proposal text in it.
    expect(JSON.stringify(calls.rpc[0].args.p_payload)).not.toContain('dollar');
    expect(JSON.stringify(result)).not.toContain(SHARE_TEXT);
  });

  it('binds approval to an already-submitted request without a second submission', async () => {
    const { admin, calls } = makeAdmin({ existingRequest: [{ id: REQUEST }], existingSubmission: [{ id: SUBMISSION }],
      disclosureRpc: { data: [{ disclosure_id: DISCLOSURE, approved_text_digest_sha256: sha256Hex(SHARE_TEXT), inserted: false }], error: null } });
    const result = await submitOperatorImprovementRequest({ ...validInput, disclosure }, { admin });
    expect(result).toMatchObject({ status: 'already_submitted', disclosure: { status: 'already_approved' } });
    expect(calls.rpc.map((call) => call.fn)).toEqual([OPERATOR_IMPROVEMENT_DISCLOSURE_FUNCTION]);
  });

  it.each([
    ['23505', { status: 'disclosure_conflict', requestId: REQUEST, submissionId: SUBMISSION }],
    ['22023', { status: 'disclosure_invalid', requestId: REQUEST, submissionId: SUBMISSION }],
    ['42501', { status: 'scope_unavailable' }],
  ] as const)('maps a refused approval (%s) without losing the durable request', async (code, expected) => {
    const { admin } = makeAdmin({ disclosureRpc: { data: null, error: { code } } });
    expect(await submitOperatorImprovementRequest({ ...validInput, disclosure }, { admin })).toEqual(expected);
  });

  it('rejects blank, over-long, or malformed proposals before any write', async () => {
    for (const bad of [
      { approvedText: ' \t\n ', approvedTextDigestSha256: sha256Hex(' \t\n ') },
      { approvedText: 'x'.repeat(2001), approvedTextDigestSha256: sha256Hex('x') },
      { approvedText: SHARE_TEXT, approvedTextDigestSha256: 'not-a-digest' },
      { approvedText: SHARE_TEXT, approvedTextDigestSha256: sha256Hex(SHARE_TEXT), approvedForPlatformStaff: true },
    ]) {
      const { admin, calls } = makeAdmin();
      expect(await submitOperatorImprovementRequest({ ...validInput, disclosure: bad }, { admin })).toEqual({ status: 'invalid_input' });
      expect(calls.rpc).toEqual([]);
    }
  });

  it('never approves a proposal that was not supplied', async () => {
    const { admin, calls } = makeAdmin();
    expect(await submitOperatorImprovementRequest(validInput, { admin })).toMatchObject({ disclosure: null });
    expect(calls.rpc.map((call) => call.fn)).toEqual([OPERATOR_IMPROVEMENT_SUBMIT_FUNCTION]);
  });
});
