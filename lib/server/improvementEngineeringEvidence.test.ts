import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  attachImprovementEngineeringEvidence,
  ENGINEERING_ARTIFACT_UNAVAILABLE,
  IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE,
  readImprovementEngineeringEvidence,
  type EngineeringEvidenceClient,
} from '@/lib/server/improvementEngineeringEvidence';
import { buildQualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';

const OWNER = { actorId: '11111111-1111-4111-8111-111111111111', email: null, role: 'member', platformOwner: true };
const CUSTOMER_ADMIN = { actorId: '22222222-2222-4222-8222-222222222222', email: null, role: 'admin', platformOwner: false };
const SUBMISSION = '33333333-3333-4333-8333-333333333333';
const REF_ID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-12-03T20:00:00.000Z');
const MANIFEST = { manifestSha256: 'a'.repeat(64) };
const ARTIFACT = { runId: 'run-4', fileName: 'inv-02.json', sha256: 'b'.repeat(64), byteLength: 1234 };

function fake(options: { rpc?: { data: unknown; error: { code?: string } | null }; rows?: unknown[] } = {}) {
  const rpc = vi.fn(async (_name: string, params: Record<string, unknown>) => options.rpc
    ?? { data: [{ ref_id: params.p_ref_id, ref_digest_sha256: params.p_ref_digest_sha256, inserted: true }], error: null });
  const filters: string[] = [];
  const tables: string[] = [];
  const from = vi.fn((table: string) => {
    tables.push(table);
    return { select: () => ({ eq: (column: string, value: string) => { filters.push(`${column}=${value}`);
      return { order: async () => ({ data: options.rows ?? [], error: null }) }; } }) };
  });
  return { rpc, from, filters, tables, admin: { rpc, from } as unknown as EngineeringEvidenceClient };
}

const deps = (admin: EngineeringEvidenceClient) => ({ admin, newId: () => REF_ID, now: () => NOW });

describe('attachImprovementEngineeringEvidence (Phase B)', () => {
  it('lets only the platform owner attach; a customer admin or anonymous caller writes nothing', async () => {
    for (const reviewer of [CUSTOMER_ADMIN, null, undefined, { ...OWNER, platformOwner: undefined }]) {
      const f = fake();
      expect(await attachImprovementEngineeringEvidence({ submissionId: SUBMISSION, kind: 'qualification_manifest', identity: MANIFEST },
        reviewer as never, deps(f.admin))).toEqual({ status: 'not_platform_owner' });
      expect(f.rpc).not.toHaveBeenCalled();
    }
  });

  it('persists exactly the contract reference through the sole-writer RPC with server identity and time', async () => {
    const f = fake();
    const result = await attachImprovementEngineeringEvidence({ submissionId: SUBMISSION, kind: 'run_artifact', identity: ARTIFACT }, OWNER, deps(f.admin));
    const expected = buildQualificationEvidenceRef({ reviewer: OWNER, kind: 'run_artifact', identity: ARTIFACT, attachedAt: NOW.toISOString() });
    expect(expected.ok).toBe(true);
    if (!expected.ok) return;
    expect(result).toEqual({ status: 'attached', refId: REF_ID, ref: expected.ref });
    expect(f.rpc).toHaveBeenCalledWith('attach_improvement_engineering_evidence_ref', {
      p_reviewer_id: OWNER.actorId, p_submission_id: SUBMISSION, p_ref_id: REF_ID, p_kind: 'run_artifact', p_identity: ARTIFACT,
      p_ref_digest_sha256: expected.ref.refDigestSha256, p_attached_at: NOW.toISOString(),
    });
  });

  it.each([
    [{ submissionId: SUBMISSION, kind: 'qualification_manifest', identity: { ...MANIFEST, excerpt: 'customer text' } }],
    [{ submissionId: SUBMISSION, kind: 'acceptance_report', identity: { repository: 'o/r', commitSha: 'c'.repeat(40), path: '../etc/passwd', blobSha: 'd'.repeat(40) } }],
    [{ submissionId: SUBMISSION, kind: 'tenant_document', identity: { documentId: SUBMISSION } }],
    [{ submissionId: 'not-a-uuid', kind: 'qualification_manifest', identity: MANIFEST }],
    [{ submissionId: SUBMISSION, kind: 'qualification_manifest', identity: MANIFEST, attachedBy: CUSTOMER_ADMIN.actorId }],
  ])('refuses invalid input before any write: %j', async (input) => {
    const f = fake();
    expect(await attachImprovementEngineeringEvidence(input, OWNER, deps(f.admin))).toEqual({ status: 'invalid_input' });
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['42501', 'not_platform_owner'], ['P0002', 'submission_not_found'], ['23505', 'digest_conflict'],
    ['22023', 'invalid_input'], ['XX000', 'persist_failed'],
  ])('maps database refusal %s to %s', async (code, status) => {
    const f = fake({ rpc: { data: null, error: { code } } });
    expect(await attachImprovementEngineeringEvidence({ submissionId: SUBMISSION, kind: 'qualification_manifest', identity: MANIFEST }, OWNER, deps(f.admin)))
      .toEqual({ status });
  });

  it('reports an idempotent replay and refuses an RPC answer for a different digest', async () => {
    const replay = fake({ rpc: { data: null, error: null } });
    replay.rpc.mockImplementation(async (_n: string, p: Record<string, unknown>) => ({ data: [{ ref_id: 'first', ref_digest_sha256: p.p_ref_digest_sha256, inserted: false }], error: null }));
    expect(await attachImprovementEngineeringEvidence({ submissionId: SUBMISSION, kind: 'qualification_manifest', identity: MANIFEST }, OWNER, deps(replay.admin)))
      .toMatchObject({ status: 'already_attached', refId: 'first' });
    const wrong = fake({ rpc: { data: [{ ref_id: 'x', ref_digest_sha256: 'f'.repeat(64), inserted: true }], error: null } });
    expect(await attachImprovementEngineeringEvidence({ submissionId: SUBMISSION, kind: 'qualification_manifest', identity: MANIFEST }, OWNER, deps(wrong.admin)))
      .toEqual({ status: 'persist_failed' });
  });
});

describe('readImprovementEngineeringEvidence (Phase B)', () => {
  const built = buildQualificationEvidenceRef({ reviewer: OWNER, kind: 'qualification_manifest', identity: MANIFEST, attachedAt: NOW.toISOString() });
  if (!built.ok) throw new Error('fixture');
  const row = { id: REF_ID, schema_version: 'qualification_evidence_ref_v1', kind: 'qualification_manifest', scope: 'engineering_evidence',
    identity: MANIFEST, ref_digest_sha256: built.ref.refDigestSha256, attached_by: OWNER.actorId,
    attached_at: '2026-12-03 20:00:00+00', source: 'reviewer_attached' };

  it('is platform-owner only and reads only this submission', async () => {
    const f = fake({ rows: [row] });
    expect(await readImprovementEngineeringEvidence(SUBMISSION, CUSTOMER_ADMIN, { admin: f.admin })).toEqual({ status: 'not_platform_owner' });
    expect(f.from).not.toHaveBeenCalled();
    const result = await readImprovementEngineeringEvidence(SUBMISSION, OWNER, { admin: f.admin });
    expect(f.tables).toEqual([IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE]);
    expect(f.filters).toEqual([`submission_id=${SUBMISSION}`]);
    expect(result).toMatchObject({ status: 'ok', refs: [{ refId: REF_ID, verification: 'verified', ref: { refDigestSha256: built.ref.refDigestSha256 } }] });
  });

  it('returns an actionable artifact-unavailable state, never artifact bytes or access', async () => {
    const result = await readImprovementEngineeringEvidence(SUBMISSION, OWNER, { admin: fake({ rows: [row] }).admin });
    if (result.status !== 'ok') throw new Error(result.status);
    expect(result.refs[0]!.artifact).toEqual(ENGINEERING_ARTIFACT_UNAVAILABLE);
    expect(result.refs[0]!.artifact.action).toMatch(/verify it offline/);
    expect(Object.keys(result.refs[0]!)).not.toContain('url');
  });

  it('flags a stored row that no longer verifies instead of trusting it', async () => {
    const tampered = { ...row, identity: { manifestSha256: 'e'.repeat(64) } };
    const extra = { ...row, id: 'x', identity: { ...MANIFEST, note: 'prose' } };
    const result = await readImprovementEngineeringEvidence(SUBMISSION, OWNER, { admin: fake({ rows: [tampered, extra] }).admin });
    if (result.status !== 'ok') throw new Error(result.status);
    expect(result.refs.map((r) => [r.verification, r.ref])).toEqual([['digest_mismatch', null], ['invalid_shape', null]]);
  });
});

describe('engineering evidence stays out of canonical truth', () => {
  const ROOT = process.cwd();
  function files(dir: string): string[] {
    return readdirSync(path.join(ROOT, dir)).flatMap((entry) => {
      const rel = path.join(dir, entry);
      if (statSync(path.join(ROOT, rel)).isDirectory()) return files(rel);
      return /\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [rel] : [];
    });
  }

  /** Source without comments, so prose that names the table is not a reader. */
  const code = (file: string) => readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

  it('only the evidence service names the table or its writer', () => {
    const readers = ['app', 'lib', 'components'].flatMap(files).filter((file) => {
      const text = code(file);
      return text.includes('improvement_engineering_evidence_refs') || text.includes('attach_improvement_engineering_evidence_ref');
    }).map((file) => file.replaceAll('\\', '/'));
    expect(readers).toEqual(['lib/server/improvementEngineeringEvidence.ts']);
  });

  it('only platform-owner surfaces use the service, and none of them takes its table name', () => {
    const users = ['app', 'lib', 'components'].flatMap(files).filter((file) =>
      code(file).includes('improvementEngineeringEvidence')).map((file) => file.replaceAll('\\', '/'));
    // The platform evidence route, and the platform-owner engineering
    // investigation (bound-submission read, prior-occurrence lookup and the
    // human-confirmed attach). Each goes through the service's own owner check.
    expect(users.sort()).toEqual([
      'app/api/internal/improvement-signals/evidence-refs/route.ts',
      'lib/server/ai/forgewingEngineeringInvestigation.ts',
      'lib/server/engineeringImprovementProposalConfirmation.ts',
      'lib/server/engineeringInvestigationTools.ts',
    ]);
    for (const file of users) {
      expect(code(file), file).not.toContain('IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE');
    }
  });
});
