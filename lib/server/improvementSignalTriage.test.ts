import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => null }));

import {
  TRIAGE_CAPABILITY_SCOPES,
  TRIAGE_DISPOSITIONS,
  TRIAGE_SEMANTICS_DEFECT_CLASSES,
  triageReviewedSummaryError,
  triageShapeError,
} from '@/lib/improvementSignalTriageContract';
import {
  readImprovementSignalTriageQueue,
  recordImprovementSignalTriage,
  type TriageClient,
} from '@/lib/server/improvementSignalTriage';

/** B8.3c: human triage of improvement signal submissions. Synthetic records only. */

const REVIEWER = { actorId: '22222222-2222-4222-8222-222222222222', email: 'platform.reviewer@example.test', role: 'admin', platformOwner: true };
const SUBMISSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ORG = '11111111-1111-4111-8111-111111111111';

function fakeClient(tables: { submissions?: unknown[]; triages?: unknown[]; disclosures?: unknown[] },
  insertError: { code?: string; message?: string } | null = null) {
  const inserted: Record<string, unknown>[] = [];
  const tablesRead: string[] = [];
  const client = {
    from(table: string) {
      tablesRead.push(table);
      return {
        select() {
          const rows = table === 'improvement_signal_submissions' ? tables.submissions ?? []
            : table === 'improvement_request_disclosures' ? tables.disclosures ?? []
              : table === 'improvement_signal_triage_reviews' ? tables.triages ?? [] : [];
          let data = [...rows] as Array<Record<string, unknown>>;
          const query = {
            eq: (column: string, value: unknown) => { data = data.filter((row) => row[column] === value); return query; },
            in: (column: string, values: readonly unknown[]) => { data = data.filter((row) => values.includes(row[column])); return query; },
            order: (column: string, options: { ascending: boolean }) => {
              data.sort((a, b) => ((a[column] as number) - (b[column] as number)) * (options.ascending ? 1 : -1)); return query; },
            limit: (count: number) => { data = data.slice(0, count); return query; },
            then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve),
          };
          return query;
        },
        insert(row: Record<string, unknown>) { inserted.push(row); return Promise.resolve({ data: null, error: insertError }); },
      };
    },
  } as unknown as TriageClient;
  return { client, inserted, tablesRead };
}

const SEMANTICS = { id: SUBMISSION, organization_id: ORG, signal_kind: 'rule_semantics_review' };
const triage = (overrides: Record<string, unknown> = {}) => ({
  submissionId: SUBMISSION, expectedTriageVersion: 0, disposition: 'route_to_engineering' as const,
  capabilityScope: 'reusable_platform_capability' as const, semanticsDefectClass: 'wording_defect' as const,
  planClassification: 'RULE' as const,
  rationale: 'Explanation reads as if the rule fires on approved overages.', ...overrides,
});

describe('recordImprovementSignalTriage (B8.3c)', () => {
  it('records version 1, binding the submission organization and signal kind, from a session reviewer', async () => {
    const fake = fakeClient({ submissions: [SEMANTICS] });
    const result = await recordImprovementSignalTriage(triage(), REVIEWER, { admin: fake.client, newId: () => 'triage-1' });
    expect(result).toEqual({ status: 'triage_recorded', triageId: 'triage-1', triageVersion: 1, disposition: 'route_to_engineering' });
    expect(fake.inserted).toEqual([{
      id: 'triage-1', submission_id: SUBMISSION, organization_id: ORG, signal_kind: 'rule_semantics_review', triage_version: 1,
      disposition: 'route_to_engineering', capability_scope: 'reusable_platform_capability', semantics_defect_class: 'wording_defect',
      plan_classification: 'RULE',
      rationale: 'Explanation reads as if the rule fires on approved overages.', reviewer_actor_id: REVIEWER.actorId,
      reviewed_summary: null, reviewed_disclosure_digest_sha256: null,
    }]);
  });

  it('requires the platform-owner grant and never a body-supplied reviewer', async () => {
    const fake = fakeClient({ submissions: [SEMANTICS] });
    expect(await recordImprovementSignalTriage(triage(), { ...REVIEWER, email: 'tenant.admin@example.test', platformOwner: false }, { admin: fake.client }))
      .toEqual({ status: 'reviewer_not_eligible', reason: 'not_platform_owner' });
    expect(await recordImprovementSignalTriage(triage(), { ...REVIEWER, platformOwner: undefined }, { admin: fake.client }))
      .toEqual({ status: 'reviewer_not_eligible', reason: 'not_platform_owner' });
    expect(await recordImprovementSignalTriage(triage(), { ...REVIEWER, actorId: 'not-a-uuid' }, { admin: fake.client }))
      .toEqual({ status: 'reviewer_unresolved' });
    expect((await recordImprovementSignalTriage({ ...triage(), reviewerActorId: REVIEWER.actorId } as never, REVIEWER,
      { admin: fake.client })).status).toBe('input_invalid');
    expect(fake.inserted).toEqual([]);
  });

  it('enforces the cross-field rules against the stored signal kind', async () => {
    const run = async (overrides: Record<string, unknown>, submission: Record<string, unknown> = SEMANTICS) =>
      recordImprovementSignalTriage(triage(overrides), REVIEWER, { admin: fakeClient({ submissions: [submission] }).client });
    expect(await run({ semanticsDefectClass: null })).toEqual({ status: 'input_invalid', reason: 'semantics_defect_class_required' });
    expect(await run({ capabilityScope: null })).toEqual({ status: 'input_invalid', reason: 'capability_scope_required' });
    expect(await run({ disposition: 'reject', capabilityScope: null })).toEqual({ status: 'input_invalid', reason: 'semantics_defect_class_not_allowed' });
    expect(await run({ disposition: 'reject', capabilityScope: null, semanticsDefectClass: null }))
      .toEqual({ status: 'input_invalid', reason: 'plan_classification_not_allowed' });
    expect((await run({ disposition: 'reject', capabilityScope: null, semanticsDefectClass: null, planClassification: null })).status)
      .toBe('triage_recorded');
    expect(await run({ planClassification: null })).toEqual({ status: 'input_invalid', reason: 'plan_classification_required' });
    expect(await run({ planClassification: 'BUILD' })).toMatchObject({ status: 'input_invalid', reason: 'planClassification' });
    const failure = { ...SEMANTICS, signal_kind: 'recurring_deterministic_failure' };
    expect(await run({}, failure)).toEqual({ status: 'input_invalid', reason: 'semantics_defect_class_not_allowed' });
    expect((await run({ semanticsDefectClass: null }, failure)).status).toBe('triage_recorded');
    expect(await run({ disposition: 'defer', semanticsDefectClass: null, planClassification: null }, failure))
      .toEqual({ status: 'input_invalid', reason: 'capability_scope_not_allowed' });
  });

  it('versions re-triage and refuses a stale view or a racing writer', async () => {
    const existing = [{ submission_id: SUBMISSION, triage_version: 1 }, { submission_id: SUBMISSION, triage_version: 2 }];
    const fake = fakeClient({ submissions: [SEMANTICS], triages: existing });
    expect(await recordImprovementSignalTriage(triage({ expectedTriageVersion: 1 }), REVIEWER, { admin: fake.client }))
      .toEqual({ status: 'version_conflict', currentTriageVersion: 2 });
    const next = await recordImprovementSignalTriage(triage({ expectedTriageVersion: 2 }), REVIEWER, { admin: fake.client, newId: () => 't3' });
    expect(next).toMatchObject({ status: 'triage_recorded', triageVersion: 3 });
    const racing = fakeClient({ submissions: [SEMANTICS] }, { code: '23505', message: 'duplicate' });
    expect((await recordImprovementSignalTriage(triage(), REVIEWER, { admin: racing.client })).status).toBe('version_conflict');
    expect(await recordImprovementSignalTriage(triage(), REVIEWER, { admin: fakeClient({}).client }))
      .toEqual({ status: 'submission_not_found' });
  });
});

const REQUEST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const PROPOSAL_DIGEST = 'c'.repeat(64);
const OPERATOR = { id: SUBMISSION, organization_id: ORG, signal_kind: 'operator_reported_improvement', operator_request_id: REQUEST };
const PROPOSAL = { request_id: REQUEST, organization_id: ORG, approved_text: 'Investigator quotes do not match the source.',
  approved_text_digest_sha256: PROPOSAL_DIGEST, approved_at: 't0', purpose: 'platform_improvement_triage',
  recipient_scope: 'eightforge_platform_staff' };
const route = (overrides: Record<string, unknown> = {}) => triage({ semanticsDefectClass: null, planClassification: 'VERIFY',
  rationale: 'Investigator replies fail its own verifier across three qualification runs.',
  reviewedDisclosureDigestSha256: PROPOSAL_DIGEST, ...overrides });
const operatorClient = (insertError: { code?: string; message?: string } | null = null, triages: unknown[] = []) =>
  fakeClient({ submissions: [OPERATOR], disclosures: [PROPOSAL], triages }, insertError);

describe('reviewed summary for routed operator requests (D-1)', () => {
  const SUMMARY = 'Extraction Investigator replies repeatedly fail the strict result schema; tighten the output contract.';

  it.each([
    ['null', null], ['omitted', undefined], ['empty', ''], ['whitespace-only', ' \t\n '], ['unicode whitespace-only', '  　'],
  ])('refuses route_to_engineering with a %s summary and writes nothing', async (_label, reviewedSummary) => {
    const fake = operatorClient();
    const input = reviewedSummary === undefined ? route() : route({ reviewedSummary });
    expect(await recordImprovementSignalTriage(input, REVIEWER, { admin: fake.client }))
      .toEqual({ status: 'input_invalid', reason: 'reviewed_summary_required' });
    expect(fake.inserted).toEqual([]);
  });

  it('records the reviewer summary in the same row as the routing, bound to the submission organization and reviewer', async () => {
    const fake = operatorClient();
    expect(await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY }), REVIEWER, { admin: fake.client, newId: () => 'triage-op' }))
      .toEqual({ status: 'triage_recorded', triageId: 'triage-op', triageVersion: 1, disposition: 'route_to_engineering' });
    expect(fake.inserted).toEqual([expect.objectContaining({ id: 'triage-op', submission_id: SUBMISSION, organization_id: ORG,
      signal_kind: 'operator_reported_improvement', disposition: 'route_to_engineering', plan_classification: 'VERIFY',
      reviewer_actor_id: REVIEWER.actorId, reviewed_summary: SUMMARY, reviewed_disclosure_digest_sha256: PROPOSAL_DIGEST })]);
  });

  it('refuses an over-long summary, and a summary on any other triage', async () => {
    const run = async (input: Record<string, unknown>, submission: Record<string, unknown> = OPERATOR) => {
      const fake = fakeClient({ submissions: [submission], disclosures: [PROPOSAL] });
      const result = await recordImprovementSignalTriage(input as never, REVIEWER, { admin: fake.client });
      return { result, inserted: fake.inserted.length };
    };
    expect(await run(route({ reviewedSummary: 'x'.repeat(501) })))
      .toEqual({ result: { status: 'input_invalid', reason: 'reviewed_summary_too_long' }, inserted: 0 });
    // 500 code points (1000 UTF-16 units) is within the limit, matching Postgres char_length.
    expect(await run(route({ reviewedSummary: '\u{1F600}'.repeat(500) })))
      .toEqual({ result: expect.objectContaining({ status: 'triage_recorded' }), inserted: 1 });
    expect(await run(route({ disposition: 'defer', capabilityScope: null, planClassification: null, reviewedSummary: SUMMARY,
      reviewedDisclosureDigestSha256: null })))
      .toEqual({ result: { status: 'input_invalid', reason: 'reviewed_summary_not_allowed' }, inserted: 0 });
    expect(await run(triage({ reviewedSummary: SUMMARY }), SEMANTICS))
      .toEqual({ result: { status: 'input_invalid', reason: 'reviewed_summary_not_allowed' }, inserted: 0 });
    expect(await run(route({ disposition: 'defer', capabilityScope: null, planClassification: null, reviewedDisclosureDigestSha256: null })))
      .toEqual({ result: expect.objectContaining({ status: 'triage_recorded' }), inserted: 1 });
  });

  it('keeps authorization and versioning ahead of the summary, and surfaces a database refusal', async () => {
    const fake = operatorClient(null, [{ submission_id: SUBMISSION, triage_version: 1 }]);
    expect(await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY }), { ...REVIEWER, platformOwner: false }, { admin: fake.client }))
      .toEqual({ status: 'reviewer_not_eligible', reason: 'not_platform_owner' });
    expect(await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY }), REVIEWER, { admin: fake.client }))
      .toEqual({ status: 'version_conflict', currentTriageVersion: 1 });
    expect(fake.inserted).toEqual([]);
    const refused = operatorClient({ code: '23514', message: 'check violation' });
    expect(await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY }), REVIEWER, { admin: refused.client }))
      .toEqual({ status: 'persist_failed', reason: 'check violation' });
  });

  it('matches the contract helper', () => {
    expect(triageReviewedSummaryError({ signalKind: 'operator_reported_improvement', disposition: 'route_to_engineering', reviewedSummary: null }))
      .toBe('reviewed_summary_required');
    expect(triageReviewedSummaryError({ signalKind: 'operator_reported_improvement', disposition: 'reject', reviewedSummary: null })).toBeNull();
  });
});

describe('customer-approved proposal binding (G-5)', () => {
  const SUMMARY = 'Recover exact quotations from validated source references.';

  it('refuses to route without an approved proposal, writing nothing', async () => {
    for (const fake of [fakeClient({ submissions: [OPERATOR] }), fakeClient({ submissions: [{ ...OPERATOR, operator_request_id: null }], disclosures: [PROPOSAL] })]) {
      expect(await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY }), REVIEWER, { admin: fake.client }))
        .toEqual({ status: 'input_invalid', reason: 'approved_disclosure_required' });
      expect(fake.inserted).toEqual([]);
    }
  });

  it('refuses a digest that is missing, malformed, or not the approved proposal', async () => {
    const run = async (digest: unknown) => {
      const fake = operatorClient();
      const result = await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY, reviewedDisclosureDigestSha256: digest }), REVIEWER, { admin: fake.client });
      return { result, inserted: fake.inserted.length };
    };
    expect(await run(null)).toEqual({ result: { status: 'input_invalid', reason: 'approved_disclosure_required' }, inserted: 0 });
    expect(await run('C'.repeat(64))).toEqual({ result: { status: 'input_invalid', reason: 'reviewed_disclosure_invalid' }, inserted: 0 });
    expect(await run('d'.repeat(64))).toEqual({ result: { status: 'input_invalid', reason: 'approved_disclosure_changed' }, inserted: 0 });
  });

  it('never binds a proposal from another organization', async () => {
    const fake = fakeClient({ submissions: [OPERATOR], disclosures: [{ ...PROPOSAL, organization_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }] });
    expect(await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY }), REVIEWER, { admin: fake.client }))
      .toEqual({ status: 'input_invalid', reason: 'approved_disclosure_required' });
    expect(fake.inserted).toEqual([]);
  });

  it('lets a reviewer defer or reject without a proposal', async () => {
    for (const disposition of ['defer', 'reject'] as const) {
      const fake = fakeClient({ submissions: [OPERATOR] });
      expect((await recordImprovementSignalTriage(route({ disposition, capabilityScope: null, planClassification: null,
        reviewedDisclosureDigestSha256: null }), REVIEWER, { admin: fake.client })).status).toBe('triage_recorded');
    }
  });

  it('shows reviewers the approved proposal only, never the original statement', async () => {
    const submissions = [
      { id: 'op-shared', organization_id: ORG, signal_kind: 'operator_reported_improvement', signal_code: 'operator_reported_improvement',
        payload: { requestKind: 'defect', evidenceRefs: [] }, read_bounds: {}, submitted_at: 't2', operator_request_id: REQUEST },
      { id: 'op-private', organization_id: ORG, signal_kind: 'operator_reported_improvement', signal_code: 'operator_reported_improvement',
        payload: { requestKind: 'defect', evidenceRefs: [] }, read_bounds: {}, submitted_at: 't1', operator_request_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1' },
      { id: 'friction', organization_id: ORG, signal_kind: 'rule_semantics_review', signal_code: 'X', payload: {}, read_bounds: {}, submitted_at: 't0',
        operator_request_id: null },
    ];
    const fake = fakeClient({ submissions, disclosures: [PROPOSAL] });
    const result = await readImprovementSignalTriageQueue({ admin: fake.client });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.rows.map((row) => [row.submissionId, row.approvedProposal?.approvedText ?? null])).toEqual([
      ['op-shared', PROPOSAL.approved_text], ['op-private', null], ['friction', null]]);
    expect(fake.tablesRead).not.toContain('improvement_conversation_requests');
  });
});

describe('proposal revisions and recurrence (G-4)', () => {
  const SUMMARY = 'Investigator excerpts are retyped instead of quoted; recover them from the cited source span.';
  const REVISED_DIGEST = 'e'.repeat(64);
  const REVISION_1 = { ...PROPOSAL, id: 'rev-1', revision: 1, supersedes_disclosure_id: null };
  const REVISION_2 = { ...PROPOSAL, id: 'rev-2', revision: 2, supersedes_disclosure_id: 'rev-1',
    approved_text: 'Investigator excerpts are retyped, not quoted.', approved_text_digest_sha256: REVISED_DIGEST };

  it('routes only on the current revision and refuses the superseded digest', async () => {
    const stale = fakeClient({ submissions: [OPERATOR], disclosures: [REVISION_1, REVISION_2] });
    expect(await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY, reviewedDisclosureDigestSha256: PROPOSAL_DIGEST }),
      REVIEWER, { admin: stale.client })).toEqual({ status: 'input_invalid', reason: 'approved_disclosure_changed' });
    expect(stale.inserted).toEqual([]);
    const current = fakeClient({ submissions: [OPERATOR], disclosures: [REVISION_2, REVISION_1] });
    expect((await recordImprovementSignalTriage(route({ reviewedSummary: SUMMARY, reviewedDisclosureDigestSha256: REVISED_DIGEST }),
      REVIEWER, { admin: current.client })).status).toBe('triage_recorded');
  });

  it('shows reviewers the current revision and the recurrence link, ids only', async () => {
    const EARLIER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const fake = fakeClient({ submissions: [{ id: SUBMISSION, organization_id: ORG, signal_kind: 'operator_reported_improvement',
      signal_code: 'operator_reported_improvement', payload: { requestKind: 'defect', evidenceRefs: [] }, read_bounds: {},
      submitted_at: 't3', operator_request_id: REQUEST, recurrence_of_submission_id: EARLIER }], disclosures: [REVISION_2, REVISION_1] });
    const result = await readImprovementSignalTriageQueue({ admin: fake.client });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.rows[0]).toMatchObject({ recurrenceOfSubmissionId: EARLIER,
      approvedProposal: { approvedText: REVISION_2.approved_text, revision: 2, supersedesDisclosureId: 'rev-1' } });
    expect(JSON.stringify(result.rows)).not.toContain(REVISION_1.approved_text);
    expect(fake.tablesRead).not.toContain('improvement_conversation_requests');
  });
});

describe('original-statement isolation (G-5)', () => {
  it('only the tenant intake service names the private statement table', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(path); continue; }
        if (!/\.(ts|tsx)$/u.test(entry.name) || /\.test\.tsx?$/u.test(entry.name)) continue;
        if (readFileSync(path, 'utf8').includes('improvement_conversation_requests')) offenders.push(path);
      }
    };
    for (const root of ['lib', 'app', 'components', 'scripts']) walk(root);
    expect(offenders).toEqual(['lib/server/operatorImprovementRequests.ts']);
  }, 60_000); // a repository walk, like the other architecture guards
});

describe('operator improvement disclosure migration (G-5)', () => {
  const sql = readFileSync('supabase/migrations/20261203200000_operator_improvement_disclosure.sql', 'utf8');

  it('has a sole writer, no insert grant, append-only rows, and a database routing guard', () => {
    expect(sql).toContain('GRANT SELECT ON public.improvement_request_disclosures TO service_role;');
    expect(sql).not.toMatch(/GRANT[^;]*\b(INSERT|UPDATE|DELETE)\b[^;]*improvement_request_disclosures/iu);
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON public.improvement_request_disclosures');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text)\n  TO service_role;');
    expect(sql).toContain('BEFORE INSERT ON public.improvement_signal_triage_reviews');
    expect(sql).not.toMatch(/\bUPDATE public\.|INSERT INTO public\.improvement_signal_triage_reviews/u);
  });
});

describe('improvement triage reviewed-summary migration (D-1)', () => {
  const sql = readFileSync('supabase/migrations/20261203190000_improvement_triage_reviewed_summary_enforced.sql', 'utf8');

  it('replaces the NULL-permissive CHECK with one that cannot pass on NULL, and never backfills', () => {
    expect(sql).toContain('DROP CONSTRAINT improvement_signal_triage_reviewed_summary_check');
    expect(sql).toMatch(/ADD CONSTRAINT improvement_signal_triage_reviewed_summary_check CHECK \(\(CASE[\s\S]*END\) IS TRUE\)/u);
    expect(sql).toContain('reviewed_summary IS NOT NULL');
    expect(sql).not.toMatch(/\b(UPDATE|DELETE FROM|INSERT INTO)\b/u);
  });
});

describe('readImprovementSignalTriageQueue (B8.3c)', () => {
  it('returns each submission with its latest triage; untriaged and deferred await triage', async () => {
    const submissions = [
      { id: 's1', organization_id: ORG, signal_kind: 'rule_semantics_review', signal_code: 'FINANCIAL_NTE_EXCEEDED', payload: {}, read_bounds: {}, submitted_at: 't2' },
      { id: 's2', organization_id: ORG, signal_kind: 'recurring_deterministic_failure', signal_code: 'inconsistent_row_pitch', payload: {}, read_bounds: {}, submitted_at: 't1' },
      { id: 's3', organization_id: ORG, signal_kind: 'recurring_deterministic_failure', signal_code: 'unpriced_row', payload: {}, read_bounds: {}, submitted_at: 't0' },
    ];
    const triages = [
      { submission_id: 's1', triage_version: 1, disposition: 'defer', capability_scope: null, semantics_defect_class: null, rationale: 'r1', reviewer_actor_id: 'a', reviewed_at: 'x' },
      { submission_id: 's1', triage_version: 2, disposition: 'route_to_engineering', capability_scope: 'reusable_platform_capability', semantics_defect_class: 'rule_logic_defect', rationale: 'r2', reviewer_actor_id: 'a', reviewed_at: 'y' },
      { submission_id: 's2', triage_version: 1, disposition: 'defer', capability_scope: null, semantics_defect_class: null, rationale: 'later', reviewer_actor_id: 'a', reviewed_at: 'z' },
    ];
    const result = await readImprovementSignalTriageQueue({ admin: fakeClient({ submissions, triages }).client });
    if (result.status !== 'ok') throw new Error(result.status);
    expect(result.rows.map((row) => [row.submissionId, row.latestTriage?.triageVersion ?? null, row.latestTriage?.disposition ?? null, row.awaitingTriage]))
      .toEqual([['s1', 2, 'route_to_engineering', false], ['s2', 1, 'defer', true], ['s3', null, null, true]]);
  });
});

describe('improvement_signal_triage_reviews migration (B8.3c)', () => {
  const sql = readFileSync('supabase/migrations/20261012050000_improvement_signal_triage_reviews.sql', 'utf8');

  it('matches the shared contract vocabulary', () => {
    for (const value of [...TRIAGE_DISPOSITIONS, ...TRIAGE_CAPABILITY_SCOPES, ...TRIAGE_SEMANTICS_DEFECT_CLASSES]) {
      expect(sql).toContain(`'${value}'::"text"`);
    }
  });

  it('is append-only, server-only, and bound to the submission organization and kind', () => {
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).not.toMatch(/CREATE POLICY/iu);
    expect(sql).toContain('GRANT SELECT, INSERT ON TABLE "public"."improvement_signal_triage_reviews" TO "service_role";');
    expect(sql).not.toMatch(/GRANT[^;]*\b(UPDATE|DELETE|TRUNCATE)\b[^;]*improvement_signal_triage_reviews/iu);
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON "public"\."improvement_signal_triage_reviews"/u);
    expect(sql).toContain('FOREIGN KEY ("submission_id", "organization_id", "signal_kind")');
    expect(sql).toContain('UNIQUE ("submission_id", "triage_version")');
  });
});

describe('triageShapeError (B8.3c contract)', () => {
  it('requires scope exactly when routed, and a defect class exactly for a routed semantics review', () => {
    expect(triageShapeError({ signalKind: 'rule_semantics_review', disposition: 'customer_config_or_mapping',
      capabilityScope: 'client_specific', semanticsDefectClass: 'wording_defect', planClassification: null })).toBeNull();
    expect(triageShapeError({ signalKind: 'forgewing_rejected', disposition: 'reject', capabilityScope: null,
      semanticsDefectClass: null, planClassification: null })).toBeNull();
    expect(triageShapeError({ signalKind: 'forgewing_rejected', disposition: 'reject', capabilityScope: 'client_specific',
      semanticsDefectClass: null, planClassification: null })).toBe('capability_scope_not_allowed');
  });

  it('requires the human Plan V2 classification exactly for route_to_engineering (B8.3d)', () => {
    const routed = { signalKind: 'recurring_manual_correction', disposition: 'route_to_engineering' as const,
      capabilityScope: 'workflow_specific', semanticsDefectClass: null };
    expect(triageShapeError({ ...routed, planClassification: null })).toBe('plan_classification_required');
    expect(triageShapeError({ ...routed, planClassification: 'VERIFY' })).toBeNull();
    for (const disposition of ['customer_config_or_mapping', 'reject', 'defer'] as const) {
      expect(triageShapeError({ signalKind: 'forgewing_rejected', disposition,
        capabilityScope: disposition === 'customer_config_or_mapping' ? 'client_specific' : null,
        semanticsDefectClass: null, planClassification: 'EXTRACT' })).toBe('plan_classification_not_allowed');
    }
  });
});
