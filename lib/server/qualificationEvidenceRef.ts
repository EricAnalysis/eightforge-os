import { createHash } from 'node:crypto';
import { z } from 'zod';
import { hashCanonical } from '@/lib/extraction/domain/hash';
import { resolveWorkflowPlatformReviewAccess, type WorkflowPlatformReviewer } from '@/lib/server/workflowPlatformReviewAccess';

/**
 * Phase F: the reference type for engineering evidence an improvement can point
 * at (a qualification manifest, a case, a verifier assertion, a run artifact,
 * an acceptance report). Phase B persists it on an improvement submission
 * (improvement_engineering_evidence_refs, sole writer
 * attach_improvement_engineering_evidence_ref, service in
 * improvementEngineeringEvidence.ts). No plan-specification key binds it yet:
 * pinning a reference set into a plan is a separate, unmade decision.
 *
 * - Content-addressed: every identity is a hash or a git object id. A
 *   reference never carries bytes or prose, so nothing can be smuggled through
 *   it and anyone holding the artifact can verify it offline.
 * - Platform-only: engineering references are attached by the platform owner,
 *   never by a customer and never by a model. Tenant documents are not
 *   attachable here; they arrive only through the customer's own request.
 * - Never truth: no canonical table, Validator, Ask or project path reads it.
 */

export const QUALIFICATION_EVIDENCE_REF_VERSION = 'qualification_evidence_ref_v1' as const;

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const gitObjectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
const repository = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u);
/** Relative POSIX path inside the repository: no root, no backslash, no `.` or `..` segment. */
const repositoryPath = z.string().max(300).refine((value) => value.length > 0
  && !value.startsWith('/') && !value.includes('\\') && !value.includes('\0')
  && value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..'), 'invalid repository path');
const fileName = z.string().max(200).regex(/^[^/\\\0]+$/u).refine((value) => value !== '.' && value !== '..');

const IDENTITY_SCHEMAS = {
  qualification_manifest: z.object({ manifestSha256: sha256 }).strict(),
  qualification_case: z.object({ manifestSha256: sha256, caseId: token }).strict(),
  verifier_assertion: z.object({
    manifestSha256: sha256, caseId: token, dimension: token, failClosedReason: z.string().regex(/^[a-z0-9_]{1,64}$/u),
  }).strict(),
  run_artifact: z.object({ runId: token, fileName, sha256, byteLength: z.number().int().min(0).max(2 ** 31) }).strict(),
  acceptance_report: z.object({ repository, commitSha: gitObjectId, path: repositoryPath, blobSha: gitObjectId }).strict(),
} as const;

export type QualificationEvidenceKind = keyof typeof IDENTITY_SCHEMAS;
export const QUALIFICATION_EVIDENCE_KINDS = Object.freeze(Object.keys(IDENTITY_SCHEMAS) as QualificationEvidenceKind[]);
export type QualificationEvidenceIdentity<K extends QualificationEvidenceKind = QualificationEvidenceKind> = z.infer<typeof IDENTITY_SCHEMAS[K]>;

const provenanceSchema = z.object({
  attachedBy: z.string().uuid(),
  attachedAt: z.string().datetime({ offset: true }),
  source: z.literal('reviewer_attached'),
}).strict();

const refSchema = z.discriminatedUnion('kind', QUALIFICATION_EVIDENCE_KINDS.map((kind) => z.object({
  schemaVersion: z.literal(QUALIFICATION_EVIDENCE_REF_VERSION),
  kind: z.literal(kind),
  scope: z.literal('engineering_evidence'),
  identity: IDENTITY_SCHEMAS[kind],
  provenance: provenanceSchema,
  refDigestSha256: sha256,
}).strict()) as unknown as [z.ZodDiscriminatedUnionOption<'kind'>, ...z.ZodDiscriminatedUnionOption<'kind'>[]]);

export type QualificationEvidenceRef = Readonly<{
  schemaVersion: typeof QUALIFICATION_EVIDENCE_REF_VERSION;
  kind: QualificationEvidenceKind;
  scope: 'engineering_evidence';
  identity: QualificationEvidenceIdentity;
  provenance: Readonly<{ attachedBy: string; attachedAt: string; source: 'reviewer_attached' }>;
  /** Over version, kind, scope and identity only: the same artifact has the same digest whoever attaches it. */
  refDigestSha256: string;
}>;

function identityDigest(kind: QualificationEvidenceKind, identity: unknown): string {
  return hashCanonical({ schemaVersion: QUALIFICATION_EVIDENCE_REF_VERSION, kind, scope: 'engineering_evidence', identity });
}

export type BuildRefResult =
  | Readonly<{ ok: true; ref: QualificationEvidenceRef }>
  | Readonly<{ ok: false; reason: 'not_platform_owner' | 'identity_missing' | 'unknown_kind' | 'invalid_identity' | 'invalid_provenance' }>;

/** Only the platform owner may attach engineering evidence; the access decision is the existing one. */
export function buildQualificationEvidenceRef(params: Readonly<{
  reviewer: (WorkflowPlatformReviewer & { actorId?: string }) | null | undefined;
  kind: unknown;
  identity: unknown;
  attachedAt: string;
}>): BuildRefResult {
  const access = resolveWorkflowPlatformReviewAccess(params.reviewer);
  if (!access.allowed) return { ok: false, reason: access.reason === 'identity_missing' ? 'identity_missing' : 'not_platform_owner' };
  if (typeof params.kind !== 'string' || !Object.hasOwn(IDENTITY_SCHEMAS, params.kind)) return { ok: false, reason: 'unknown_kind' };
  const kind = params.kind as QualificationEvidenceKind;
  const identity = IDENTITY_SCHEMAS[kind].safeParse(params.identity);
  if (!identity.success) return { ok: false, reason: 'invalid_identity' };
  const provenance = provenanceSchema.safeParse({
    attachedBy: params.reviewer?.actorId, attachedAt: params.attachedAt, source: 'reviewer_attached',
  });
  if (!provenance.success) return { ok: false, reason: 'invalid_provenance' };
  return {
    ok: true,
    ref: Object.freeze({
      schemaVersion: QUALIFICATION_EVIDENCE_REF_VERSION, kind, scope: 'engineering_evidence' as const,
      identity: Object.freeze(identity.data), provenance: Object.freeze(provenance.data),
      refDigestSha256: identityDigest(kind, identity.data),
    }),
  };
}

/** Re-validates a stored or transmitted reference: strict shape and a matching digest, or refused. */
export function verifyQualificationEvidenceRef(value: unknown):
  Readonly<{ ok: true; ref: QualificationEvidenceRef }> | Readonly<{ ok: false; reason: 'invalid_shape' | 'digest_mismatch' }> {
  const parsed = refSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reason: 'invalid_shape' };
  const ref = parsed.data as unknown as QualificationEvidenceRef;
  if (identityDigest(ref.kind, ref.identity) !== ref.refDigestSha256) return { ok: false, reason: 'digest_mismatch' };
  return { ok: true, ref };
}

/** Order-free digest of a set of references, for a triage to pin later. Duplicates count once. */
export function qualificationEvidenceSetDigest(refs: readonly QualificationEvidenceRef[]): string {
  return hashCanonical({
    schemaVersion: QUALIFICATION_EVIDENCE_REF_VERSION,
    refs: [...new Set(refs.map((ref) => ref.refDigestSha256))].sort(),
  });
}

/** Git's object id for a blob with these bytes (SHA-1 repositories). */
export function gitBlobSha1(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

/** Offline integrity: do these bytes match what the reference names? Reads nothing itself. */
export function artifactMatchesRef(ref: QualificationEvidenceRef, bytes: Uint8Array): boolean {
  if (ref.kind === 'run_artifact') {
    const identity = ref.identity as QualificationEvidenceIdentity<'run_artifact'>;
    return bytes.byteLength === identity.byteLength && createHash('sha256').update(bytes).digest('hex') === identity.sha256;
  }
  if (ref.kind === 'acceptance_report') {
    const identity = ref.identity as QualificationEvidenceIdentity<'acceptance_report'>;
    return identity.blobSha.length === 40 && gitBlobSha1(bytes) === identity.blobSha;
  }
  if (ref.kind === 'qualification_manifest') {
    return createHash('sha256').update(bytes).digest('hex') === (ref.identity as QualificationEvidenceIdentity<'qualification_manifest'>).manifestSha256;
  }
  return false;
}
