import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { SCENARIO_EVIDENCE } from '@/lib/evaluation/selfImprovement/run4Inv02Scenario';
import { resolveEngineeringArtifact, type EngineeringArtifactConfig } from '@/lib/server/engineeringArtifactResolver';
import {
  createEngineeringInvestigationLedger,
  ENGINEERING_INVESTIGATION_TOOLS,
  executeEngineeringInvestigationTool,
  type EngineeringInvestigationScope,
} from '@/lib/server/engineeringInvestigationTools';
import { FORGEWING_READ_TOOLS } from '@/lib/server/ai/forgewingGeneralTools';
import { buildQualificationEvidenceRef, type QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';

// Each test shells out to git several times; Windows process start-up is slow.
vi.setConfig({ testTimeout: 60_000 });

const actor = { actorId: '22222222-2222-4222-8222-222222222222', platformOwner: true };
function ref(kind: string, identity: unknown): QualificationEvidenceRef {
  const built = buildQualificationEvidenceRef({ reviewer: actor, kind, identity, attachedAt: '2026-12-04T00:00:00Z' });
  if (!built.ok) throw new Error(`fixture ${built.reason}`);
  return built.ref;
}
const scenario = Object.fromEntries(SCENARIO_EVIDENCE.map((e) => [e.id, ref(e.kind, e.identity)])) as Record<string, QualificationEvidenceRef>;

const runRoot = mkdtempSync(path.join(tmpdir(), 'ef-run-root-'));
mkdirSync(path.join(runRoot, 'synthetic-run'));
const runBytes = Buffer.from(JSON.stringify({ caseId: 'synthetic-case', note: 'synthetic run artifact for tests only' }));
writeFileSync(path.join(runRoot, 'synthetic-run', '0001.json'), runBytes);
const runRef = ref('run_artifact', { runId: 'synthetic-run', fileName: '0001.json',
  sha256: createHash('sha256').update(runBytes).digest('hex'), byteLength: runBytes.byteLength });

const config: EngineeringArtifactConfig = { repositoryRoot: process.cwd(), repository: 'EricAnalysis/eightforge-os', runArtifactRoot: runRoot };

function scope(overrides: Partial<EngineeringInvestigationScope> = {}) {
  const recordAudit = vi.fn(async () => {});
  const evidence = [scenario.E1!, scenario.E2!, scenario.E3!, scenario.E6!, runRef];
  const value: EngineeringInvestigationScope = { admin: {} as never, actor, requestId: 'investigation-1', evidence,
    providerId: 'anthropic', approvedDisclosure: new Set(), artifactConfig: config, boundSubmission: null,
    recordAudit, ...overrides };
  return { scope: value, recordAudit, ledger: createEngineeringInvestigationLedger(value.evidence) };
}

describe('engineering artifact resolver', () => {
  it('locates repository objects and run artifacts only where the reference places them exactly', () => {
    expect(resolveEngineeringArtifact(scenario.E6!, config)).toMatchObject({ status: 'located',
      provenance: { source: 'repository_object', blobSha: '2dd0420ec5d207b2a7df5a7e2821eb3b1de416d9' } });
    const manifest = resolveEngineeringArtifact(scenario.E1!, config);
    expect(manifest).toMatchObject({ status: 'located' });
    if (manifest.status === 'located') {
      expect(createHash('sha256').update(manifest.bytes).digest('hex')).toBe(
        '8010838c8ef24b46343f3f7c3021c1e09bb63255f410d38a17dba1ea504413b6');
    }
    expect(resolveEngineeringArtifact(runRef, config)).toMatchObject({ status: 'located',
      provenance: { source: 'run_artifact_root', runId: 'synthetic-run' } });
    expect(resolveEngineeringArtifact(scenario.E2!, config)).toEqual({ status: 'derived_kind' });
  });

  it('refuses unconfigured locations, other repositories, unlisted paths and missing files', () => {
    expect(resolveEngineeringArtifact(scenario.E6!, { ...config, repositoryRoot: null }))
      .toEqual({ status: 'unavailable', reason: 'repository_not_configured' });
    expect(resolveEngineeringArtifact(scenario.E6!, { ...config, repository: 'someone/else' }))
      .toEqual({ status: 'unavailable', reason: 'repository_mismatch' });
    const unlisted = ref('acceptance_report', { ...(scenario.E6!.identity as object), path: 'lib/server/getActorContext.ts' });
    expect(resolveEngineeringArtifact(unlisted, config)).toEqual({ status: 'unavailable', reason: 'path_not_allowlisted' });
    const missing = ref('run_artifact', { runId: 'synthetic-run', fileName: 'absent.json', sha256: 'a'.repeat(64), byteLength: 1 });
    expect(resolveEngineeringArtifact(missing, config)).toEqual({ status: 'unavailable', reason: 'artifact_missing' });
    expect(resolveEngineeringArtifact(runRef, { ...config, runArtifactRoot: null }))
      .toEqual({ status: 'unavailable', reason: 'run_root_not_configured' });
  });
});

describe('engineering investigation tools', () => {
  it('are never offered to a customer conversation', () => {
    const customer = new Set<string>(FORGEWING_READ_TOOLS.map((tool) => tool.name));
    expect(ENGINEERING_INVESTIGATION_TOOLS.some((tool) => customer.has(tool.name))).toBe(false);
  });

  it('verifies, journals and withholds content unless disclosure was approved for that reference', async () => {
    const { scope: s, ledger, recordAudit } = scope();
    const withheld = await executeEngineeringInvestigationTool(s, ledger, 'inspect_engineering_evidence',
      { ref_digest: scenario.E6!.refDigestSha256 }) as Record<string, unknown>;
    expect(withheld).toMatchObject({ status: 'verified', contentInspected: true, providerDisclosure: 'withheld',
      contentWithheld: 'provider_disclosure_not_approved' });
    expect(withheld).not.toHaveProperty('content');
    expect(recordAudit).toHaveBeenCalledWith(s.admin, expect.objectContaining({ authorization: 'allowed',
      retrieval: 'verified', providerDisclosure: 'withheld', refDigestSha256: scenario.E6!.refDigestSha256 }),
    scenario.E6, expect.any(Uint8Array));

    const approved = scope({ approvedDisclosure: new Set([scenario.E6!.refDigestSha256]) });
    const disclosed = await executeEngineeringInvestigationTool(approved.scope, approved.ledger, 'inspect_engineering_evidence',
      { ref_digest: scenario.E6!.refDigestSha256 }) as Record<string, unknown>;
    expect(disclosed).toMatchObject({ status: 'verified', providerDisclosure: 'approved',
      content: expect.objectContaining({ overall: 'fail', manifestSha256: '8010838c8ef24b46343f3f7c3021c1e09bb63255f410d38a17dba1ea504413b6' }) });
  });

  it('derives a case from its verified manifest and corroborates an assertion only from verified content', async () => {
    const { scope: s, ledger, recordAudit } = scope({ approvedDisclosure: new Set([scenario.E2!.refDigestSha256]) });
    const early = await executeEngineeringInvestigationTool(s, ledger, 'inspect_engineering_evidence',
      { ref_digest: scenario.E3!.refDigestSha256 });
    expect(early).toMatchObject({ status: 'not_corroborated', corroboratedBy: [] });
    const derived = await executeEngineeringInvestigationTool(s, ledger, 'inspect_engineering_evidence',
      { ref_digest: scenario.E2!.refDigestSha256 }) as Record<string, unknown>;
    expect(derived).toMatchObject({ status: 'derived', providerDisclosure: 'approved',
      content: expect.objectContaining({ id: 'inv-02-incorrect-contractor' }) });
    // Manifest read for derivation is journaled as withheld; the case disclosure separately as approved.
    expect(recordAudit).toHaveBeenCalledWith(s.admin, expect.objectContaining({ providerDisclosure: 'withheld',
      retrieval: 'verified', refDigestSha256: scenario.E1!.refDigestSha256 }), expect.anything(), expect.any(Uint8Array));
    expect(recordAudit).toHaveBeenCalledWith(s.admin, expect.objectContaining({ providerDisclosure: 'approved',
      retrieval: 'verified', refDigestSha256: scenario.E2!.refDigestSha256 }), scenario.E2, expect.any(Uint8Array));
    await executeEngineeringInvestigationTool(s, ledger, 'inspect_engineering_evidence', { ref_digest: scenario.E6!.refDigestSha256 });
    const corroborated = await executeEngineeringInvestigationTool(s, ledger, 'inspect_engineering_evidence',
      { ref_digest: scenario.E3!.refDigestSha256 });
    expect(corroborated).toMatchObject({ status: 'corroborated', corroboratedBy: [scenario.E6!.refDigestSha256] });
  });

  it('journals out-of-scope requests as denied and stops when the journal cannot be written', async () => {
    const { scope: s, ledger, recordAudit } = scope();
    expect(await executeEngineeringInvestigationTool(s, ledger, 'inspect_engineering_evidence', { ref_digest: 'b'.repeat(64) }))
      .toMatchObject({ status: 'not_in_investigation_scope' });
    expect(recordAudit).toHaveBeenCalledWith(s.admin, expect.objectContaining({ authorization: 'denied',
      retrieval: 'invalid_reference', refDigestSha256: null }), null, null);
    const failing = scope({ recordAudit: async () => { throw new Error('engineering_evidence_audit_failed'); } });
    await expect(executeEngineeringInvestigationTool(failing.scope, failing.ledger, 'inspect_engineering_evidence',
      { ref_digest: runRef.refDigestSha256 })).rejects.toThrow('engineering_evidence_audit_failed');
  });

  it('reports changed run artifact bytes as a digest mismatch', async () => {
    const changed = ref('run_artifact', { runId: 'synthetic-run', fileName: '0001.json', sha256: 'c'.repeat(64),
      byteLength: runBytes.byteLength });
    const { scope: s, ledger } = scope({ evidence: [changed] });
    expect(await executeEngineeringInvestigationTool(s, ledger, 'inspect_engineering_evidence', { ref_digest: changed.refDigestSha256 }))
      .toMatchObject({ status: 'digest_mismatch' });
  });

  it('searches prior occurrences by artifact and verifier failure class, returning ids and enums only', async () => {
    const calls: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
    const builder = (table: string) => {
      const entry = { table, filters: [] as Array<[string, unknown]> };
      calls.push(entry);
      const rows = table === 'improvement_engineering_evidence_refs'
        ? [{ submission_id: '55555555-5555-4555-8555-555555555555', kind: 'verifier_assertion',
          ref_digest_sha256: 'd'.repeat(64), identity: {}, attached_at: '2026-12-01T00:00:00Z', signal_kind: 'operator_reported_improvement' }]
        : [{ submission_id: '55555555-5555-4555-8555-555555555555', triage_version: 2, disposition: 'defer',
          plan_classification: null, reviewed_at: '2026-12-02T00:00:00Z' }];
      const chain: Record<string, unknown> = {
        select: () => chain,
        in: (column: string, values: unknown) => { entry.filters.push([column, values]); return chain; },
        eq: (column: string, value: unknown) => { entry.filters.push([column, value]); return chain; },
        limit: () => chain,
        then: (resolve: (value: unknown) => unknown) => resolve({ data: rows, error: null }),
      };
      return chain;
    };
    const { scope: s, ledger } = scope({ admin: { from: builder } as never });
    const result = await executeEngineeringInvestigationTool(s, ledger, 'find_prior_engineering_occurrences', {});
    expect(result).toMatchObject({ status: 'ok', searchedFailureClasses: ['verifier_unsupported_excerpt'],
      occurrences: [{ submissionId: '55555555-5555-4555-8555-555555555555', matchedOn: ['same_verifier_failure_class'],
        latestTriage: { disposition: 'defer', triageVersion: 2 } }] });
    expect(calls.some((c) => c.filters.some(([column, value]) => column === 'identity->>failClosedReason'
      && value === 'verifier_unsupported_excerpt'))).toBe(true);
    expect(ledger.priorOccurrenceSearch.submissionIds.has('55555555-5555-4555-8555-555555555555')).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/rationale|reviewed_summary|approved_text/u);
  });

  it('records a finding only after server verification and limits attempts', async () => {
    const { scope: s, ledger } = scope();
    const rejected = await executeEngineeringInvestigationTool(s, ledger, 'submit_engineering_finding', { resolution_path: 'x' });
    expect(rejected).toMatchObject({ status: 'rejected', attemptsRemaining: 1 });
    await executeEngineeringInvestigationTool(s, ledger, 'submit_engineering_finding', {});
    expect(await executeEngineeringInvestigationTool(s, ledger, 'submit_engineering_finding', {}))
      .toEqual({ status: 'attempts_exhausted' });
  });
});
