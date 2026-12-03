import { describe, expect, it, vi } from 'vitest';

import { sha256Hex } from '@/lib/extraction/domain/hash';
import { buildRepositoryPlanContent } from '@/lib/repositoryPlanContent';
import { buildRepositoryPlanFoundation } from '@/lib/repositoryPlanFoundation';
import { RepositoryPlanGuidanceInputSchema } from '@/lib/repositoryPlanGuidance';
import { buildOperatorImprovementPayload } from '@/lib/server/operatorImprovementRequests';
import { runOneRepositoryPlanGenerationJob } from '@/lib/server/repositoryPlanGenerationWorker';
import type { VerifiedRepositorySnapshot } from '@/lib/server/repositoryPlanSnapshot';
import { createWorkflowRepositoryPlanRun } from '@/lib/server/workflowRepositoryPlanRuns';
import { buildTriagedSignalImplementationPlan } from '@/lib/triagedSignalImplementationPlan';
import { TriagedSignalImplementationPlanSchema } from '@/lib/triagedSignalPlanSchema';

/**
 * G-6 deterministic chain, no provider and no paid AI: operator request →
 * approved proposal → durable text-free submission → platform triage with the
 * reviewer summary and the proposal digest → Plan V1 → provider data-policy
 * gate → Plan V2 job → worker input validation → stop before the provider.
 * Nothing here records an engineering review or a Linear projection.
 */

const ORG = 'a0000000-0000-4000-8000-000000000001';
const REQUEST = 'd0000000-0000-4000-8000-000000000001';
const SUBMISSION = 'e0000000-0000-4000-8000-000000000001';
const TRIAGE = 'f0000000-0000-4000-8000-000000000001';
const DOC = 'a0000000-0000-4000-8000-000000000101';
const STATEMENT = 'Our Hillsdale invoice 2026-007 quotes are wrong; the client contact is Pat at 555-0100.';
const PROPOSAL = 'Investigator quotations do not match the source document verbatim.';
const SUMMARY = 'Investigator excerpts are not verbatim; consider recovering quotations from validated source references.';

const payload = buildOperatorImprovementPayload({ requestId: REQUEST, requestKind: 'defect', statement: STATEMENT,
  documentIds: [DOC] });
const submissionRow = { id: SUBMISSION, signal_kind: 'operator_reported_improvement',
  signal_code: 'operator_reported_improvement', payload };
const triageRow = { id: TRIAGE, submission_id: SUBMISSION, signal_kind: 'operator_reported_improvement',
  triage_version: 1, disposition: 'route_to_engineering', capability_scope: 'reusable_platform_capability',
  semantics_defect_class: null, plan_classification: 'ADVISORY', reviewed_summary: SUMMARY,
  reviewed_disclosure_digest_sha256: sha256Hex(PROPOSAL) };

const build = (submission: Record<string, unknown> = submissionRow, triage: Record<string, unknown> = triageRow) =>
  buildTriagedSignalImplementationPlan({ submissionRow: submission, triageRow: triage });

function planOf(result: ReturnType<typeof build>) {
  if (!result.ok) throw new Error(result.code);
  return result.artifact;
}

describe('operator improvement Plan V1 (G-6)', () => {
  it('plans from the reviewer summary, digest-only evidence and the proposal digest, never the statement', () => {
    const plan = planOf(build());
    expect(TriagedSignalImplementationPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.source.pin).toEqual({ sourceKind: 'triaged_improvement_signal', submissionId: SUBMISSION,
      triageReviewId: TRIAGE, triageVersion: 1 });
    expect(plan.plannedSteps[0].specification).toEqual({ signalKind: 'operator_reported_improvement',
      requestKind: 'defect', evidenceRefs: [`sha256:${sha256Hex(DOC)}`], reviewedSummary: SUMMARY,
      approvedDisclosureDigestSha256: sha256Hex(PROPOSAL), triageDisposition: 'route_to_engineering',
      capabilityScope: 'reusable_platform_capability', semanticsDefectClass: null, planClassification: 'ADVISORY' });
    const serialized = JSON.stringify(plan);
    for (const forbidden of [STATEMENT, 'Hillsdale', '555-0100', PROPOSAL, sha256Hex(STATEMENT), REQUEST, DOC, ORG]) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(plan).toMatchObject({ authority: 'non_authoritative', executable: false, grantsExecutionAuthority: false });
  });

  it.each([
    ['missing reviewer summary', { reviewed_summary: null }],
    ['blank reviewer summary', { reviewed_summary: ' \t ' }],
    ['over-long reviewer summary', { reviewed_summary: 'x'.repeat(501) }],
    ['missing proposal digest', { reviewed_disclosure_digest_sha256: null }],
    ['malformed proposal digest', { reviewed_disclosure_digest_sha256: 'A'.repeat(64) }],
    ['a semantics defect class', { semantics_defect_class: 'rule_too_strict' }],
    ['no capability scope', { capability_scope: null }],
  ])('refuses a triage with %s', (_label, change) => {
    expect(build(submissionRow, { ...triageRow, ...change })).toEqual({ ok: false, code: 'invalid_triage' });
  });

  it('refuses a triage that does not route to engineering', () => {
    expect(build(submissionRow, { ...triageRow, disposition: 'defer', capability_scope: null, plan_classification: null,
      reviewed_summary: null, reviewed_disclosure_digest_sha256: null })).toEqual({ ok: false, code: 'not_routed_to_engineering' });
    expect(build(submissionRow, { ...triageRow, disposition: 'approve_everything' }))
      .toEqual({ ok: false, code: 'not_routed_to_engineering' });
  });

  it('refuses a payload carrying text or any key outside the text-free projection', () => {
    for (const tampered of [
      { ...payload, statement: STATEMENT },
      { ...payload, approvedText: PROPOSAL },
      { ...payload, evidenceRefs: ['not-a-digest'] },
      { ...payload, requestKind: 'feature' },
      { ...payload, schemaVersion: 'operator_improvement_v2' },
    ]) {
      expect(build({ ...submissionRow, payload: tampered })).toEqual({ ok: false, code: 'invalid_payload' });
    }
    expect(build(submissionRow, { ...triageRow, rationale: 'private reviewer note' })).toEqual({ ok: false, code: 'invalid_evidence' });
    expect(build({ ...submissionRow, organization_id: ORG })).toEqual({ ok: false, code: 'invalid_evidence' });
  });

  it('refuses a mismatched source', () => {
    expect(build(submissionRow, { ...triageRow, submission_id: TRIAGE })).toEqual({ ok: false, code: 'source_mismatch' });
    expect(build({ ...submissionRow, signal_code: 'other' })).toEqual({ ok: false, code: 'source_mismatch' });
  });

  it('detects tampering with the plan, its pin or its specification', () => {
    const plan = planOf(build()) as unknown as Record<string, any>;
    const clone = () => JSON.parse(JSON.stringify(plan)) as Record<string, any>;
    const summary = clone();
    summary.plannedSteps[0].specification.reviewedSummary = 'Ship a fix to production now.';
    const pin = clone();
    pin.source.pin.triageVersion = 2;
    const statement = clone();
    statement.plannedSteps[0].specification.statement = STATEMENT;
    const authority = clone();
    authority.grantsExecutionAuthority = true;
    for (const tampered of [summary, pin, statement, authority]) {
      expect(TriagedSignalImplementationPlanSchema.safeParse(tampered).success).toBe(false);
    }
  });

  it('keeps friction signals unchanged: a friction triage may not carry a summary or a proposal digest', () => {
    const friction = { id: SUBMISSION, signal_kind: 'recurring_deterministic_failure', signal_code: 'unrecognized_reason',
      payload: { schemaVersion: 'friction_signal_v1', signalKind: 'recurring_deterministic_failure', code: 'unrecognized_reason',
        catalogueFingerprint: null, counts: { occurrences: 5, documents: 4, projects: 2 }, recordRefs: [],
        rootCauseCategory: null, defectClass: null } };
    const frictionTriage = { id: TRIAGE, submission_id: SUBMISSION, signal_kind: 'recurring_deterministic_failure',
      triage_version: 1, disposition: 'route_to_engineering', capability_scope: 'reusable_platform_capability',
      semantics_defect_class: null, plan_classification: 'EXTRACT' };
    const before = planOf(build(friction, frictionTriage));
    // The worker's source read now returns NULL for both new columns; the plan is identical.
    expect(planOf(build(friction, { ...frictionTriage, reviewed_summary: null, reviewed_disclosure_digest_sha256: null })))
      .toEqual(before);
    expect(build(friction, { ...frictionTriage, reviewed_summary: SUMMARY })).toEqual({ ok: false, code: 'invalid_triage' });
    expect(build(friction, { ...frictionTriage, reviewed_disclosure_digest_sha256: 'c'.repeat(64) }))
      .toEqual({ ok: false, code: 'invalid_triage' });
    expect(Object.keys(before.plannedSteps[0].specification).sort()).toEqual(['capabilityScope', 'catalogueFingerprint',
      'counts', 'planClassification', 'recordRefs', 'rootCauseCategory', 'semanticsDefectClass', 'signalCode',
      'signalKind', 'triageDisposition']);
  });
});

type Rows = Record<string, unknown>;
function adminWith(tables: Readonly<{ triage: Rows; submission: Rows & { organization_id?: string } }>) {
  const selects: Array<{ table: string; columns: string }> = [];
  const client = {
    from(table: string) {
      return {
        select(columns: string) {
          selects.push({ table, columns });
          const source = table === 'improvement_signal_triage_reviews' ? tables.triage
            : table === 'improvement_signal_submissions' ? tables.submission : null;
          const picked = source === null ? null : Object.fromEntries(columns.split(',').map((column) => column.trim())
            .map((column) => [column, (source as Rows)[column] ?? null]));
          const query = { eq: () => query, maybeSingle: () => Promise.resolve({ data: picked, error: null }) };
          return query;
        },
      };
    },
    rpc: vi.fn(),
  };
  return { client: client as never, selects };
}

describe('operator improvement Plan V2 job creation (G-6, B4 provider disclosure)', () => {
  const actor = { actorId: 'c0000000-0000-4000-8000-0000000000c1', email: null, role: 'owner' };
  const request = { triageReviewId: TRIAGE, triageVersion: 1, classification: 'ADVISORY' as const };
  const admin = () => adminWith({ triage: triageRow, submission: { ...submissionRow, organization_id: ORG } });

  it('blocks with an actionable state, creating no job, until the organization approves the provider', async () => {
    for (const decision of [
      { approved: false as const, reason: 'not_approved' as const, contentClass: 'text_excerpts' as const },
      { approved: false as const, reason: 'revoked' as const, contentClass: 'text_excerpts' as const },
      { approved: false as const, reason: 'lookup_failed' as const, contentClass: null },
    ]) {
      const { client } = admin();
      const resolveDataPolicy = vi.fn().mockResolvedValue(decision);
      const result = await createWorkflowRepositoryPlanRun(request, actor, { admin: client, resolveDataPolicy });
      expect(result).toEqual({ ok: false, code: 'provider_disclosure_not_authorized',
        blocked: { provider: 'anthropic', contentClass: 'text_excerpts', reason: decision.reason } });
      expect(resolveDataPolicy).toHaveBeenCalledWith(client, { organizationId: ORG, provider: 'anthropic',
        contentClasses: ['text_excerpts'] });
      expect((client as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
    }
  });

  it('queues the exact Plan V1 identity once the organization approves, reading no statement', async () => {
    const { client, selects } = admin();
    (client as { rpc: ReturnType<typeof vi.fn> }).rpc.mockResolvedValue({ data: [{ job_id: '10000000-0000-4000-8000-000000000001',
      job_status: 'pending', created_at: '2026-12-03T00:00:00Z' }], error: null });
    const result = await createWorkflowRepositoryPlanRun(request, actor, { admin: client,
      resolveDataPolicy: vi.fn().mockResolvedValue({ approved: true, eventIds: ['p1'] }) });
    expect(result).toEqual({ ok: true, job: { jobId: '10000000-0000-4000-8000-000000000001', status: 'pending',
      classification: 'ADVISORY' } });
    expect((client as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith(
      'create_workflow_repository_plan_generation_job_from_triage', expect.objectContaining({
        p_triage_review_id: TRIAGE, p_triage_version: 1, p_classification: 'ADVISORY',
        p_implementation_plan_v1_digest_sha256: planOf(build()).digest.value }));
    expect(selects.map((entry) => entry.table)).not.toContain('improvement_conversation_requests');
    expect(selects.map((entry) => entry.table)).not.toContain('improvement_request_disclosures');
    // The organization is read on its own, only for the policy check.
    expect(selects.filter((entry) => /organization/u.test(entry.columns))).toEqual([
      { table: 'improvement_signal_submissions', columns: 'organization_id' }]);
  });

  it('refuses an unrouted, summary-less or proposal-less triage before any policy lookup', async () => {
    for (const change of [{ reviewed_summary: null }, { reviewed_disclosure_digest_sha256: null },
      { disposition: 'defer', capability_scope: null, plan_classification: null }]) {
      const { client } = adminWith({ triage: { ...triageRow, ...change }, submission: { ...submissionRow, organization_id: ORG } });
      const resolveDataPolicy = vi.fn();
      expect(await createWorkflowRepositoryPlanRun(request, actor, { admin: client, resolveDataPolicy }))
        .toEqual({ ok: false, code: 'invalid_pin' });
      expect(resolveDataPolicy).not.toHaveBeenCalled();
    }
  });
});

describe('operator improvement worker input (G-6)', () => {
  const plan = planOf(build());
  const snapshot = { repositoryUrl: 'https://github.com/example/repository', objectFormat: 'sha1', commitSha: 'a'.repeat(40),
    branchName: 'main', worktreeDirty: false, untrackedPolicy: 'excluded_from_trusted_manifest',
    submoduleStatus: { state: 'none' } } as VerifiedRepositorySnapshot;
  const job = { job_id: '10000000-0000-4000-8000-000000000001', claim_token: '20000000-0000-4000-8000-000000000001',
    claim_status: 'acquired' as const, assessment_id: null, assessment_version: null, review_id: null, review_version: null,
    classification: 'ADVISORY' as const, implementation_plan_v1_digest_sha256: plan.digest.value };

  function workerDependencies(source: unknown, captured: unknown[]) {
    return {
      client: { rpc: vi.fn() },
      claim: vi.fn().mockResolvedValue({ ok: true, job }),
      readSource: vi.fn(),
      readSignalSource: vi.fn().mockResolvedValue(source),
      verifySnapshot: vi.fn().mockReturnValue({ ok: true, snapshot }),
      loadCatalog: vi.fn().mockReturnValue({ ok: true, catalogDigestSha256: 'e'.repeat(64), manifest: [], evidence: [] }),
      collectContent: vi.fn(({ foundation }) => {
        const built = buildRepositoryPlanContent({ foundation, classification: 'ADVISORY', collected: [] });
        return built.ok ? { ok: true, bundle: built.artifact } : built;
      }),
      beginProvider: vi.fn(),
      // No provider: capture the validated input and stop as the disabled gate would.
      runGuidance: vi.fn(async (input: unknown) => { captured.push(input); return { status: 'skipped', reason: 'forgewing_disabled' }; }),
      persist: vi.fn(),
      succeed: vi.fn(),
      fail: vi.fn().mockResolvedValue({ ok: true }),
    } as never as Parameters<typeof runOneRepositoryPlanGenerationJob>[1] & Record<string, ReturnType<typeof vi.fn>>;
  }

  it('validates a provider input that carries the reviewer summary and no customer text', async () => {
    const captured: unknown[] = [];
    const dependencies = workerDependencies({ ok: true, source: { submission_row: submissionRow, triage_row: triageRow } }, captured);
    const result = await runOneRepositoryPlanGenerationJob('C:\\repo', dependencies);
    expect(result).toEqual({ status: 'failed', jobId: job.job_id, code: 'provider_disabled' });
    expect(dependencies.readSource).not.toHaveBeenCalled();
    expect(dependencies.beginProvider).not.toHaveBeenCalled();
    expect(dependencies.persist).not.toHaveBeenCalled();
    expect(dependencies.succeed).not.toHaveBeenCalled();
    expect(captured).toHaveLength(1);
    const input = captured[0] as { steps: Array<{ specification: Record<string, unknown> }> };
    expect(RepositoryPlanGuidanceInputSchema.safeParse(input).success).toBe(true);
    expect(input.steps.map((step) => step.specification.reviewedSummary)).toEqual([SUMMARY]);
    const serialized = JSON.stringify(input);
    for (const forbidden of [STATEMENT, 'Hillsdale', '555-0100', PROPOSAL, sha256Hex(STATEMENT), ORG]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('fails closed when the database withholds the source (policy revoked or proposal unbound)', async () => {
    const captured: unknown[] = [];
    const dependencies = workerDependencies({ ok: false, code: 'not_found' }, captured);
    expect(await runOneRepositoryPlanGenerationJob('C:\\repo', dependencies))
      .toEqual({ status: 'failed', jobId: job.job_id, code: 'trusted_source_invalid' });
    expect(dependencies.runGuidance).not.toHaveBeenCalled();
  });

  it('fails closed on a tampered source row or a pin that no longer matches the job', async () => {
    for (const triage of [{ ...triageRow, reviewed_summary: 'Ship it.' }, { ...triageRow, triage_version: 2 },
      { ...triageRow, reviewed_disclosure_digest_sha256: 'd'.repeat(64) }]) {
      const captured: unknown[] = [];
      const dependencies = workerDependencies({ ok: true, source: { submission_row: submissionRow, triage_row: triage } }, captured);
      expect(await runOneRepositoryPlanGenerationJob('C:\\repo', dependencies))
        .toEqual({ status: 'failed', jobId: job.job_id, code: 'trusted_source_invalid' });
      expect(captured).toEqual([]);
    }
    const captured: unknown[] = [];
    const dependencies = workerDependencies({ ok: true, source: { submission_row: { ...submissionRow,
      payload: { ...payload, statement: STATEMENT } }, triage_row: triageRow } }, captured);
    expect(await runOneRepositoryPlanGenerationJob('C:\\repo', dependencies))
      .toEqual({ status: 'failed', jobId: job.job_id, code: 'trusted_source_invalid' });
    expect(captured).toEqual([]);
  });

  it('builds a foundation from the operator plan with the existing B1 foundation', () => {
    const foundation = buildRepositoryPlanFoundation({ trustedPlanV1: plan, repositorySnapshot: snapshot,
      manifest: [], evidence: [], repositoryEvidenceCatalogDigestSha256: 'e'.repeat(64) });
    expect(foundation.ok).toBe(true);
  });
});
