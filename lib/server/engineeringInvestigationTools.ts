import type { SupabaseClient } from '@supabase/supabase-js';

import { canonicalJson } from '@/lib/extraction/domain/hash';
import { inspectControlledEngineeringEvidence,
  type EngineeringEvidenceDecision } from '@/lib/evaluation/selfImprovement/controlledEngineeringEvidence';
import { recordEngineeringEvidenceAccess } from '@/lib/server/controlledEngineeringEvidenceAccess';
import { resolveEngineeringArtifact, type EngineeringArtifactConfig } from '@/lib/server/engineeringArtifactResolver';
import {
  artifactContentStrings,
  ENGINEERING_FINDING_INPUT_SCHEMA,
  verifyEngineeringFinding,
  type FindingVerification,
  type InvestigationEvidenceRecord,
  type InvestigationObservations,
} from '@/lib/server/engineeringInvestigationFinding';
import { IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE } from '@/lib/server/improvementEngineeringEvidence';
import { IMPROVEMENT_SIGNAL_TRIAGE_TABLE } from '@/lib/server/improvementSignalTriage';
import { buildQualificationEvidenceRef, type QualificationEvidenceIdentity,
  type QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';
import type { WorkflowPlatformReviewer } from '@/lib/server/workflowPlatformReviewAccess';

/**
 * Server-owned tools for the controlled engineering investigation, ForgeWing's
 * platform-only conversation. None of these tools exists in any customer
 * conversation (`FORGEWING_READ_TOOLS` is a separate list), and the route that
 * uses them refuses anyone who is not the platform owner.
 *
 * - The investigation's evidence set is fixed by the platform owner before the
 *   model runs (references they supply, or the references attached to the
 *   bound improvement submission). A model can only name a digest from that
 *   set; it never supplies a path, a file name or an identity.
 * - Every inspection goes through `inspectControlledEngineeringEvidence`
 *   (platform-owner check, reference re-verification, byte digest check) and
 *   its decision is written to the durable access journal before anything is
 *   returned. A failed journal write ends the investigation.
 * - Artifact content reaches the provider only for references the platform
 *   owner approved for that provider in this request. Otherwise the model
 *   receives the verification outcome and identity, never the content.
 * - Prior-occurrence search returns ids, enums and timestamps only.
 */

export const ENGINEERING_EXECUTION_CONTEXT = 'controlled_engineering_qualification' as const;
const MAX_CONTENT_CHARS = 20_000;
const PRIOR_OCCURRENCE_LIMIT = 50;

export type EngineeringAuditWriter = (
  admin: Pick<SupabaseClient, 'from'>,
  decision: EngineeringEvidenceDecision,
  reference: QualificationEvidenceRef | null,
  bytes: Uint8Array | null,
) => Promise<void>;

export type EngineeringInvestigationScope = Readonly<{
  admin: SupabaseClient;
  actor: WorkflowPlatformReviewer & { actorId: string };
  requestId: string;
  evidence: readonly QualificationEvidenceRef[];
  providerId: string;
  /** Reference digests the platform owner approved for `providerId` in this request. */
  approvedDisclosure: ReadonlySet<string>;
  artifactConfig: EngineeringArtifactConfig;
  boundSubmission: Readonly<{ submissionId: string; signalKind: string; signalCode: string; submittedAt: string;
    latestTriageVersion: number; latestDisposition: string | null;
    /** Customer-approved proposal; present only when the organization's data policy allows this provider. */
    approvedProposalText: string | null; approvedProposalDigestSha256: string | null;
    proposalProviderDisclosure: 'approved' | 'withheld' | 'none' }> | null;
  recordAudit?: EngineeringAuditWriter;
  now?: () => Date;
}>;

/** Mutable record of what the server did in one investigation. Never built from model claims. */
export type EngineeringInvestigationLedger = {
  evidence: Map<string, InvestigationEvidenceRecord>;
  /** Parsed verified content, server-side only (for corroboration). */
  content: Map<string, unknown>;
  priorOccurrenceSearch: { performed: boolean; submissionIds: Set<string> };
  finding: FindingVerification | null;
  findingAttempts: number;
};

export function createEngineeringInvestigationLedger(evidence: readonly QualificationEvidenceRef[]): EngineeringInvestigationLedger {
  return {
    evidence: new Map(evidence.map((ref) => [ref.refDigestSha256, Object.freeze({ ref, outcome: 'not_inspected' as const,
      contentInspected: false, providerDisclosure: 'withheld' as const, contentStrings: [] })])),
    content: new Map(),
    priorOccurrenceSearch: { performed: false, submissionIds: new Set() },
    finding: null,
    findingAttempts: 0,
  };
}

export function ledgerObservations(ledger: EngineeringInvestigationLedger): InvestigationObservations {
  return { evidence: ledger.evidence, priorOccurrenceSearch: ledger.priorOccurrenceSearch };
}

const refArg = { type: 'object', properties: { ref_digest: { type: 'string', description: 'A ref_digest from list_engineering_evidence.' } },
  required: ['ref_digest'], additionalProperties: false } as const;

export const ENGINEERING_INVESTIGATION_TOOLS = Object.freeze([
  { name: 'list_engineering_evidence', description: 'List the engineering evidence references authorized for this investigation: kind, content-addressed identity, ref_digest, inspection outcome and whether content may be shown to you.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'inspect_engineering_evidence', description: 'Retrieve one authorized reference and verify its bytes against its identity. Returns the verification outcome and provenance, and the content only when the platform owner approved disclosure of that reference. A qualification case is derived from its verified manifest; a verifier assertion is corroborated only by artifacts already verified in this investigation.', input_schema: refArg },
  { name: 'find_prior_engineering_occurrences', description: 'Search earlier improvement submissions for the same artifact or the same verifier failure class. Returns submission ids, triage dispositions and dates only. Bounded; not proof of absence.', input_schema: { type: 'object', properties: { ref_digest: { type: 'string' } }, additionalProperties: false } },
  { name: 'read_bound_improvement_submission', description: 'Read the improvement submission this investigation is bound to: kind, latest triage disposition, and the customer-approved proposal when its disclosure to you is permitted.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'submit_engineering_finding', description: 'Submit your conclusion. The server verifies every citation against evidence it verified in this investigation and rejects unsupported conclusions with the problems listed. Cite ref_digest values.', input_schema: ENGINEERING_FINDING_INPUT_SCHEMA },
] as const);

export type EngineeringInvestigationToolName = typeof ENGINEERING_INVESTIGATION_TOOLS[number]['name'];

function digestArg(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = (input as Record<string, unknown>).ref_digest;
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value) ? value : null;
}

function parseContent(bytes: Uint8Array): unknown {
  const textValue = Buffer.from(bytes).toString('utf8');
  try { return JSON.parse(textValue); } catch { return textValue; }
}

function boundedContent(content: unknown): Readonly<{ content: unknown; contentTruncated: boolean }> {
  const serialized = typeof content === 'string' ? content : JSON.stringify(content);
  return serialized.length <= MAX_CONTENT_CHARS ? { content, contentTruncated: false }
    : { content: serialized.slice(0, MAX_CONTENT_CHARS), contentTruncated: true };
}

function setRecord(ledger: EngineeringInvestigationLedger, ref: QualificationEvidenceRef,
  patch: Partial<Omit<InvestigationEvidenceRecord, 'ref'>>): InvestigationEvidenceRecord {
  const current = ledger.evidence.get(ref.refDigestSha256);
  const next = Object.freeze({ ref, outcome: 'not_inspected' as const, contentInspected: false,
    providerDisclosure: 'withheld' as const, contentStrings: [] as readonly string[], ...current, ...patch });
  ledger.evidence.set(ref.refDigestSha256, next);
  return next;
}

function summary(record: InvestigationEvidenceRecord) {
  return { ref_digest: record.ref.refDigestSha256, kind: record.ref.kind, identity: record.ref.identity,
    outcome: record.outcome, contentInspected: record.contentInspected, providerDisclosure: record.providerDisclosure };
}

function approvedProvider(scope: EngineeringInvestigationScope, ref: QualificationEvidenceRef): string | null {
  return scope.approvedDisclosure.has(ref.refDigestSha256) ? scope.providerId : null;
}

/** Bytes-backed kinds: resolve, verify, journal, then (maybe) disclose. */
async function inspectBytes(scope: EngineeringInvestigationScope, ledger: EngineeringInvestigationLedger,
  ref: QualificationEvidenceRef, discloseTo: string | null) {
  const located = resolveEngineeringArtifact(ref, scope.artifactConfig);
  const bytes = located.status === 'located' ? located.bytes : null;
  const writer = scope.recordAudit ?? recordEngineeringEvidenceAccess;
  const result = await inspectControlledEngineeringEvidence({
    executionContext: ENGINEERING_EXECUTION_CONTEXT, requestId: scope.requestId, actor: scope.actor,
    reference: ref, artifactBytes: bytes, providerId: scope.providerId, approvedProviderId: discloseTo,
    recordDecision: (decision) => writer(scope.admin, decision, ref, bytes),
  });
  return { located, result };
}

async function inspectEvidence(scope: EngineeringInvestigationScope, ledger: EngineeringInvestigationLedger, refDigest: string) {
  const record = ledger.evidence.get(refDigest);
  if (!record) {
    // Journal the refused request too: an out-of-scope digest is a denied access attempt.
    await inspectControlledEngineeringEvidence({ executionContext: ENGINEERING_EXECUTION_CONTEXT, requestId: scope.requestId,
      actor: scope.actor, reference: null, artifactBytes: null, providerId: scope.providerId, approvedProviderId: null,
      recordDecision: (decision) => (scope.recordAudit ?? recordEngineeringEvidenceAccess)(scope.admin, decision, null, null) });
    return { status: 'not_in_investigation_scope', ref_digest: refDigest };
  }
  const ref = record.ref;

  if (ref.kind === 'run_artifact' || ref.kind === 'acceptance_report' || ref.kind === 'qualification_manifest') {
    const { located, result } = await inspectBytes(scope, ledger, ref, approvedProvider(scope, ref));
    if (result.status !== 'verified') {
      const updated = setRecord(ledger, ref, { outcome: result.reason === 'digest_mismatch' ? 'digest_mismatch' : 'unavailable' });
      return { status: updated.outcome, ...summary(updated),
        reason: located.status === 'unavailable' ? located.reason : result.reason ?? null };
    }
    const parsed = parseContent(result.inspectionBytes!);
    ledger.content.set(ref.refDigestSha256, parsed);
    const disclosed = result.providerBytes !== undefined;
    const updated = setRecord(ledger, ref, { outcome: 'verified', contentInspected: true,
      providerDisclosure: disclosed ? 'approved' : 'withheld', contentStrings: artifactContentStrings(parsed) });
    return { status: 'verified', ...summary(updated),
      provenance: located.status === 'located' ? located.provenance : null,
      ...(disclosed ? boundedContent(parsed) : { contentWithheld: 'provider_disclosure_not_approved' }) };
  }

  if (ref.kind === 'qualification_case') {
    const identity = ref.identity as QualificationEvidenceIdentity<'qualification_case'>;
    const manifest = buildQualificationEvidenceRef({ reviewer: scope.actor, kind: 'qualification_manifest',
      identity: { manifestSha256: identity.manifestSha256 }, attachedAt: (scope.now?.() ?? new Date()).toISOString() });
    if (!manifest.ok) return { status: 'unavailable', ...summary(record), reason: manifest.reason };
    // The parent manifest is read for derivation only; its whole content is never disclosed here.
    const { located, result } = await inspectBytes(scope, ledger, manifest.ref, null);
    if (result.status !== 'verified') {
      const updated = setRecord(ledger, ref, { outcome: 'unavailable' });
      return { status: 'unavailable', ...summary(updated),
        reason: located.status === 'unavailable' ? located.reason : result.reason ?? null };
    }
    const parsedManifest = parseContent(result.inspectionBytes!) as { cases?: unknown };
    const entry = Array.isArray(parsedManifest?.cases)
      ? parsedManifest.cases.find((candidate: unknown) => candidate && typeof candidate === 'object'
        && ((candidate as Record<string, unknown>).id === identity.caseId
          || (candidate as Record<string, unknown>).caseId === identity.caseId)) : undefined;
    const caseBytes = entry ? Buffer.from(canonicalJson(entry), 'utf8') : null;
    const discloseTo = approvedProvider(scope, ref);
    const disclosure = entry && discloseTo ? 'approved' as const : 'withheld' as const;
    await (scope.recordAudit ?? recordEngineeringEvidenceAccess)(scope.admin, {
      executionContext: ENGINEERING_EXECUTION_CONTEXT, requestId: scope.requestId, actorId: scope.actor.actorId,
      refDigestSha256: ref.refDigestSha256, providerId: scope.providerId, authorization: 'allowed',
      retrieval: entry ? 'verified' : 'not_attempted', providerDisclosure: disclosure,
    }, ref, caseBytes);
    if (!entry) {
      const updated = setRecord(ledger, ref, { outcome: 'unavailable' });
      return { status: 'unavailable', ...summary(updated), reason: 'case_not_in_verified_manifest' };
    }
    ledger.content.set(ref.refDigestSha256, entry);
    const updated = setRecord(ledger, ref, { outcome: 'derived', contentInspected: true, providerDisclosure: disclosure,
      contentStrings: artifactContentStrings(entry) });
    return { status: 'derived', ...summary(updated), derivedFrom: manifest.ref.refDigestSha256,
      ...(disclosure === 'approved' ? boundedContent(entry) : { contentWithheld: 'provider_disclosure_not_approved' }) };
  }

  // verifier_assertion: identity only; corroborated by content already verified in this investigation.
  const identity = ref.identity as QualificationEvidenceIdentity<'verifier_assertion'>;
  await inspectBytes(scope, ledger, ref, null); // journals the identity-only decision (retrieval not_attempted)
  const corroboratedBy = [...ledger.content.entries()].filter(([digest, content]) => {
    const source = ledger.evidence.get(digest);
    return source && source.outcome === 'verified' && assertionInContent(content, identity);
  }).map(([digest]) => digest).sort();
  const updated = setRecord(ledger, ref, { outcome: corroboratedBy.length > 0 ? 'corroborated' : 'not_corroborated' });
  return { status: updated.outcome, ...summary(updated), corroboratedBy,
    ...(corroboratedBy.length === 0 ? { hint: 'Inspect the artifacts that record this verifier outcome first.' } : {}) };
}

/** True when verified content records this exact case outcome under this manifest. */
function assertionInContent(content: unknown, identity: QualificationEvidenceIdentity<'verifier_assertion'>): boolean {
  if (!content || typeof content !== 'object') return false;
  const root = content as Record<string, unknown>;
  if (root.manifestSha256 !== identity.manifestSha256) return false;
  let found = false;
  const visit = (value: unknown) => {
    if (found || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const record = value as Record<string, unknown>;
    if ((record.caseId === identity.caseId || record.id === identity.caseId)
      && record.failClosedReason === identity.failClosedReason) { found = true; return; }
    Object.values(record).forEach(visit);
  };
  visit(root);
  return found;
}

type Rows = { data: unknown; error: unknown };

async function findPriorOccurrences(scope: EngineeringInvestigationScope, ledger: EngineeringInvestigationLedger, input: unknown) {
  const requested = digestArg(input);
  if (input && typeof input === 'object' && 'ref_digest' in (input as object) && !requested) return { status: 'invalid_arguments' };
  const refs = requested ? [ledger.evidence.get(requested)?.ref].filter(Boolean) as QualificationEvidenceRef[]
    : [...ledger.evidence.values()].map((record) => record.ref);
  if (requested && refs.length === 0) return { status: 'not_in_investigation_scope', ref_digest: requested };
  const digests = refs.map((ref) => ref.refDigestSha256);
  const failureClasses = [...new Set(refs.filter((ref) => ref.kind === 'verifier_assertion')
    .map((ref) => (ref.identity as QualificationEvidenceIdentity<'verifier_assertion'>).failClosedReason))];
  const columns = 'submission_id, kind, ref_digest_sha256, identity, attached_at, signal_kind';
  const reads: Array<PromiseLike<Rows>> = [];
  if (digests.length > 0) {
    reads.push(scope.admin.from(IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE).select(columns)
      .in('ref_digest_sha256', digests).limit(PRIOR_OCCURRENCE_LIMIT) as unknown as PromiseLike<Rows>);
  }
  for (const failClosedReason of failureClasses) {
    reads.push(scope.admin.from(IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE).select(columns)
      .eq('kind', 'verifier_assertion').eq('identity->>failClosedReason', failClosedReason)
      .limit(PRIOR_OCCURRENCE_LIMIT) as unknown as PromiseLike<Rows>);
  }
  const results = await Promise.all(reads);
  if (results.some((result) => result.error)) return { status: 'read_failed' };
  const rows = results.flatMap((result) => (Array.isArray(result.data) ? result.data : []) as Array<Record<string, unknown>>);
  const bySubmission = new Map<string, { submissionId: string; signalKind: string; matchedOn: Set<string>; firstAttachedAt: string }>();
  for (const row of rows) {
    if (typeof row.submission_id !== 'string') continue;
    const matched = digests.includes(row.ref_digest_sha256 as string) ? 'same_artifact' : 'same_verifier_failure_class';
    const entry = bySubmission.get(row.submission_id) ?? { submissionId: row.submission_id,
      signalKind: String(row.signal_kind ?? ''), matchedOn: new Set<string>(), firstAttachedAt: String(row.attached_at ?? '') };
    entry.matchedOn.add(matched);
    if (String(row.attached_at ?? '') < entry.firstAttachedAt) entry.firstAttachedAt = String(row.attached_at);
    bySubmission.set(row.submission_id, entry);
  }
  const ids = [...bySubmission.keys()];
  const latest = new Map<string, Record<string, unknown>>();
  if (ids.length > 0) {
    const triage = await (scope.admin.from(IMPROVEMENT_SIGNAL_TRIAGE_TABLE)
      .select('submission_id, triage_version, disposition, plan_classification, reviewed_at')
      .in('submission_id', ids) as unknown as PromiseLike<Rows>);
    if (triage.error) return { status: 'read_failed' };
    for (const row of (Array.isArray(triage.data) ? triage.data : []) as Array<Record<string, unknown>>) {
      const key = row.submission_id as string;
      const existing = latest.get(key);
      if (!existing || (row.triage_version as number) > (existing.triage_version as number)) latest.set(key, row);
    }
  }
  ledger.priorOccurrenceSearch.performed = true;
  ids.forEach((id) => ledger.priorOccurrenceSearch.submissionIds.add(id));
  return {
    status: 'ok',
    occurrences: [...bySubmission.values()].sort((a, b) => a.firstAttachedAt.localeCompare(b.firstAttachedAt)).map((entry) => {
      const triage = latest.get(entry.submissionId);
      return { submissionId: entry.submissionId, signalKind: entry.signalKind, matchedOn: [...entry.matchedOn].sort(),
        firstAttachedAt: entry.firstAttachedAt,
        latestTriage: triage ? { triageVersion: triage.triage_version, disposition: triage.disposition,
          planClassification: triage.plan_classification ?? null, reviewedAt: triage.reviewed_at } : null };
    }),
    searchedFailureClasses: failureClasses,
    limit: PRIOR_OCCURRENCE_LIMIT,
    complete: rows.length < PRIOR_OCCURRENCE_LIMIT * Math.max(1, reads.length),
  };
}

function readBoundSubmission(scope: EngineeringInvestigationScope) {
  const bound = scope.boundSubmission;
  if (!bound) return { status: 'not_bound' };
  return {
    status: 'ok', submissionId: bound.submissionId, signalKind: bound.signalKind, signalCode: bound.signalCode,
    submittedAt: bound.submittedAt, latestTriageVersion: bound.latestTriageVersion, latestDisposition: bound.latestDisposition,
    approvedProposal: bound.approvedProposalText !== null
      ? { text: bound.approvedProposalText, digestSha256: bound.approvedProposalDigestSha256 }
      : { withheld: bound.proposalProviderDisclosure === 'withheld' ? 'organization_data_policy_does_not_allow_provider' : 'no_approved_proposal',
        digestSha256: bound.approvedProposalDigestSha256 },
  };
}

const MAX_FINDING_ATTEMPTS = 2;

function submitFinding(ledger: EngineeringInvestigationLedger, input: unknown) {
  if (ledger.finding?.status === 'verified') return { status: 'already_recorded' };
  if (ledger.findingAttempts >= MAX_FINDING_ATTEMPTS) return { status: 'attempts_exhausted' };
  ledger.findingAttempts += 1;
  const verification = verifyEngineeringFinding(input, ledgerObservations(ledger));
  ledger.finding = verification;
  return verification.status === 'verified'
    ? { status: 'recorded', findingDigestSha256: verification.findingDigestSha256,
      next: 'Now answer the operator in plain language, consistent with the recorded finding.' }
    : { status: 'rejected', problems: verification.problems, attemptsRemaining: MAX_FINDING_ATTEMPTS - ledger.findingAttempts };
}

export async function executeEngineeringInvestigationTool(
  scope: EngineeringInvestigationScope,
  ledger: EngineeringInvestigationLedger,
  name: string,
  input: unknown,
): Promise<unknown> {
  switch (name as EngineeringInvestigationToolName) {
    case 'list_engineering_evidence':
      return { status: 'ok', evidence: [...ledger.evidence.values()].map(summary) };
    case 'inspect_engineering_evidence': {
      const refDigest = digestArg(input);
      return refDigest ? inspectEvidence(scope, ledger, refDigest) : { status: 'invalid_arguments' };
    }
    case 'find_prior_engineering_occurrences':
      return findPriorOccurrences(scope, ledger, input);
    case 'read_bound_improvement_submission':
      return readBoundSubmission(scope);
    case 'submit_engineering_finding':
      return submitFinding(ledger, input);
    default:
      return { status: 'unsupported_tool' };
  }
}

/** Deterministic, provider-free retrieval of the whole evidence set (inspections are journaled). */
export async function inspectAllEngineeringEvidence(
  scope: EngineeringInvestigationScope, ledger: EngineeringInvestigationLedger,
): Promise<void> {
  const order = (kind: string) => (kind === 'verifier_assertion' ? 1 : 0);
  const refs = [...ledger.evidence.values()].map((record) => record.ref).sort((a, b) => order(a.kind) - order(b.kind));
  for (const ref of refs) await inspectEvidence(scope, ledger, ref.refDigestSha256);
}
