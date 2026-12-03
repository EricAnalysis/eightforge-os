import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  artifactMatchesRef,
  buildQualificationEvidenceRef,
  gitBlobSha1,
  qualificationEvidenceSetDigest,
  QUALIFICATION_EVIDENCE_KINDS,
  verifyQualificationEvidenceRef,
  type QualificationEvidenceRef,
} from './qualificationEvidenceRef';

const OWNER = { platformOwner: true, actorId: '11111111-1111-4111-8111-111111111111' };
const AT = '2026-12-03T18:00:00.000Z';
const M = 'a'.repeat(64);
const bytes = new TextEncoder().encode('hello\n');
const shaOf = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const IDENTITIES = {
  qualification_manifest: { manifestSha256: M },
  qualification_case: { manifestSha256: M, caseId: 'inv-02' },
  verifier_assertion: { manifestSha256: M, caseId: 'inv-02', dimension: 'excerpt_exactness', failClosedReason: 'verifier_unsupported_excerpt' },
  run_artifact: { runId: 'run-4', fileName: 'inv-02.response.json', sha256: shaOf(bytes), byteLength: bytes.byteLength },
  acceptance_report: { repository: 'example-org/example-repo', commitSha: 'b'.repeat(40), path: 'docs/reports/run-4.md', blobSha: gitBlobSha1(bytes) },
} as const;

const build = (kind: keyof typeof IDENTITIES, reviewer: unknown = OWNER) => {
  const result = buildQualificationEvidenceRef({ reviewer: reviewer as never, kind, identity: IDENTITIES[kind], attachedAt: AT });
  if (!result.ok) throw new Error(result.reason);
  return result.ref;
};

describe('qualification evidence reference: authorization and provenance', () => {
  it.each([
    [null, 'identity_missing'],
    [undefined, 'identity_missing'],
    [{ platformOwner: false, actorId: OWNER.actorId }, 'not_platform_owner'],
    [{ platformOwner: 'true', actorId: OWNER.actorId }, 'not_platform_owner'],
    [{ platformOwner: 1, actorId: OWNER.actorId }, 'not_platform_owner'],
  ])('refuses %j', (reviewer, reason) => {
    expect(buildQualificationEvidenceRef({ reviewer: reviewer as never, kind: 'qualification_manifest', identity: IDENTITIES.qualification_manifest, attachedAt: AT }))
      .toEqual({ ok: false, reason });
  });

  it('records who attached it, when, and that a reviewer did', () => {
    expect(build('run_artifact').provenance).toEqual({ attachedBy: OWNER.actorId, attachedAt: AT, source: 'reviewer_attached' });
    expect(buildQualificationEvidenceRef({ reviewer: { platformOwner: true }, kind: 'qualification_manifest', identity: IDENTITIES.qualification_manifest, attachedAt: AT }))
      .toEqual({ ok: false, reason: 'invalid_provenance' });
    expect(buildQualificationEvidenceRef({ reviewer: OWNER, kind: 'qualification_manifest', identity: IDENTITIES.qualification_manifest, attachedAt: 'yesterday' }))
      .toEqual({ ok: false, reason: 'invalid_provenance' });
  });

  it('does not attach tenant documents or anything not in the closed list', () => {
    for (const kind of ['project_document', 'statement', 'excerpt', '__proto__', 'toString', 7]) {
      expect(buildQualificationEvidenceRef({ reviewer: OWNER, kind, identity: { documentIdDigestSha256: M }, attachedAt: AT }))
        .toEqual({ ok: false, reason: 'unknown_kind' });
    }
    expect(QUALIFICATION_EVIDENCE_KINDS).not.toContain('project_document');
  });
});

describe('qualification evidence reference: content-addressed, never content', () => {
  it('builds every kind and verifies it round-trip', () => {
    for (const kind of Object.keys(IDENTITIES) as (keyof typeof IDENTITIES)[]) {
      const ref = build(kind);
      expect(ref.scope).toBe('engineering_evidence');
      expect(verifyQualificationEvidenceRef(JSON.parse(JSON.stringify(ref)))).toEqual({ ok: true, ref: JSON.parse(JSON.stringify(ref)) });
    }
  });

  it.each([
    ['an excerpt beside the identity', { ...IDENTITIES.qualification_case, excerpt: 'Unit price $1.5 million' }],
    ['a statement', { ...IDENTITIES.qualification_manifest, statement: 'customer words' }],
    ['a short hash', { manifestSha256: 'abc' }],
    ['an uppercase hash', { manifestSha256: 'A'.repeat(64) }],
  ])('refuses an identity with %s', (_label, identity) => {
    const kind = 'statement' in identity || 'manifestSha256' in identity && !('caseId' in identity) ? 'qualification_manifest' : 'qualification_case';
    expect(buildQualificationEvidenceRef({ reviewer: OWNER, kind, identity, attachedAt: AT })).toEqual({ ok: false, reason: 'invalid_identity' });
  });

  it.each(['../secrets.txt', '/etc/passwd', 'docs\\a.md', 'docs/./a.md', 'docs//a.md', '', 'docs/../../x'])('refuses repository path %j', (path) => {
    expect(buildQualificationEvidenceRef({ reviewer: OWNER, kind: 'acceptance_report', identity: { ...IDENTITIES.acceptance_report, path }, attachedAt: AT }))
      .toEqual({ ok: false, reason: 'invalid_identity' });
  });

  it('refuses a run artifact file name that is a path', () => {
    expect(buildQualificationEvidenceRef({ reviewer: OWNER, kind: 'run_artifact', identity: { ...IDENTITIES.run_artifact, fileName: '../x.json' }, attachedAt: AT }))
      .toEqual({ ok: false, reason: 'invalid_identity' });
  });

  it('is the same digest whoever attaches it, and differs for a different artifact', () => {
    const a = build('qualification_case');
    const b = buildQualificationEvidenceRef({ reviewer: { platformOwner: true, actorId: '22222222-2222-4222-8222-222222222222' },
      kind: 'qualification_case', identity: IDENTITIES.qualification_case, attachedAt: '2026-12-04T00:00:00Z' });
    expect(b.ok && b.ref.refDigestSha256).toBe(a.refDigestSha256);
    expect(build('verifier_assertion').refDigestSha256).not.toBe(a.refDigestSha256);
  });
});

describe('qualification evidence reference: integrity', () => {
  it('refuses a tampered identity, digest, scope or extra key', () => {
    const ref = JSON.parse(JSON.stringify(build('verifier_assertion'))) as Record<string, any>;
    expect(verifyQualificationEvidenceRef({ ...ref, identity: { ...ref.identity, caseId: 'inv-03' } })).toEqual({ ok: false, reason: 'digest_mismatch' });
    expect(verifyQualificationEvidenceRef({ ...ref, refDigestSha256: 'c'.repeat(64) })).toEqual({ ok: false, reason: 'digest_mismatch' });
    expect(verifyQualificationEvidenceRef({ ...ref, scope: 'tenant_document' })).toEqual({ ok: false, reason: 'invalid_shape' });
    expect(verifyQualificationEvidenceRef({ ...ref, note: 'extra' })).toEqual({ ok: false, reason: 'invalid_shape' });
    expect(verifyQualificationEvidenceRef({ ...ref, provenance: { ...ref.provenance, source: 'model_attached' } })).toEqual({ ok: false, reason: 'invalid_shape' });
    expect(verifyQualificationEvidenceRef({ ...ref, kind: 'qualification_manifest' })).toEqual({ ok: false, reason: 'invalid_shape' });
  });

  it('checks artifact bytes offline: sha256 and size, git blob id, manifest hash', () => {
    expect(gitBlobSha1(bytes)).toBe('ce013625030ba8dba906f756967f9e9ca394464a'); // git hash-object of "hello\n"
    expect(artifactMatchesRef(build('run_artifact'), bytes)).toBe(true);
    expect(artifactMatchesRef(build('acceptance_report'), bytes)).toBe(true);
    const changed = new TextEncoder().encode('hello!\n');
    expect(artifactMatchesRef(build('run_artifact'), changed)).toBe(false);
    expect(artifactMatchesRef(build('acceptance_report'), changed)).toBe(false);
    const manifest = buildQualificationEvidenceRef({ reviewer: OWNER, kind: 'qualification_manifest', identity: { manifestSha256: shaOf(bytes) }, attachedAt: AT });
    expect(manifest.ok && artifactMatchesRef(manifest.ref, bytes)).toBe(true);
    expect(artifactMatchesRef(build('qualification_case'), bytes)).toBe(false);
  });

  it('pins a set independent of order and duplicates', () => {
    const refs: QualificationEvidenceRef[] = [build('run_artifact'), build('qualification_case'), build('run_artifact')];
    expect(qualificationEvidenceSetDigest(refs)).toBe(qualificationEvidenceSetDigest([refs[1], refs[0]]));
    expect(qualificationEvidenceSetDigest(refs)).not.toBe(qualificationEvidenceSetDigest([refs[0]]));
  });
});

describe('qualification evidence reference: isolation', () => {
  it('is read by nothing yet and reads no database, provider or file', () => {
    const source = readFileSync(join(__dirname, 'qualificationEvidenceRef.ts'), 'utf8');
    expect(source).not.toMatch(/supabase|fetch\(|anthropic|readFileSync|node:fs/i);
  });
});
