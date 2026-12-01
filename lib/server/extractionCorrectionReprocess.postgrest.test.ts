/**
 * Extraction correction end-to-end qualification (2026-12-01) over a DISPOSABLE
 * PostgreSQL + PostgREST stack: docs/audits/extraction-correction-reprocessing-2026-12-01/
 * evidence/run-e2e-postgrest-wsl.py seeds one organization, project, actor and
 * contract document row, then runs this file. Skipped unless ECR_E2E_URL and
 * ECR_E2E_JWT_SECRET are set.
 *
 * Every write goes through the production path, never a direct fixture insert:
 *   - upload identity: persistUploadedSourceArtifactIdentity (the upload route's writer);
 *   - Nodes extraction: extractDocument on the real fixture PDF bytes;
 *   - publication: publishProcessedBlobExtraction (A1 publication + A2 normalization);
 *   - correction and re-approval: POST /api/documents/[id]/facts/override.
 * Every read goes through the production reader the surface uses:
 *   - Document Review: GET /api/documents/[id] + the page's blob selection +
 *     buildDocumentIntelligenceViewModel;
 *   - Project Truth: GET /api/projects/[id]/governed-facts +
 *     resolveCanonicalProjectTruthSections;
 *   - Validator: runProjectValidation (load + execute; nothing persisted).
 * Only the actor context and the admin client are substituted; the
 * revalidation request is observed, not run.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env.ECR_E2E_URL;
const secret = process.env.ECR_E2E_JWT_SECRET;
const ORG = 'ec000000-0000-4000-8000-000000000001';
const ACTOR = 'ec000000-0000-4000-8000-000000000099';
const PROJECT = 'ec000000-0000-4000-8000-000000000301';
const DOC = 'ec000000-0000-4000-8000-000000000101';
const FIXTURE = path.resolve('docs/testing/synthetic-fde-pilot/customer/documents/initial/01-master-services-agreement.pdf');
const CORRECTED = '2026-03-01';

const { adminRef, revalidationMock } = vi.hoisted(() => ({
  adminRef: { current: null as unknown }, revalidationMock: vi.fn(async () => null),
}));
vi.mock('@/lib/server/getActorContext', () => ({
  getActorContext: async () => ({ ok: true, actor: { organizationId: ORG, actorId: ACTOR, role: 'member' } }),
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => adminRef.current }));
vi.mock('@/lib/validator/revalidationRequests', () => ({ requestFactOverrideRevalidation: revalidationMock }));

import { POST as correctFact } from '@/app/api/documents/[id]/facts/override/route';
import { GET as getDocument } from '@/app/api/documents/[id]/route';
import { GET as getGovernedFacts } from '@/app/api/projects/[id]/governed-facts/route';
import { pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import { resolveCorrectionContinuity } from '@/lib/documentFactCorrectionContinuity';
import { buildDocumentIntelligenceViewModel } from '@/lib/documentIntelligenceViewModel';
import { persistUploadedSourceArtifactIdentity } from '@/lib/extraction/persistence/sourceArtifactIdentity';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';
import { publishProcessedBlobExtraction } from '@/lib/server/blobExtractionPublication';
import { extractDocument } from '@/lib/server/documentExtraction';
import { runProjectValidation } from '@/lib/validator/projectValidator';

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}
function client(token: string): SupabaseClient {
  return createClient('http://disposable.invalid', token, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
      .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init) },
  });
}
let service: SupabaseClient;
/** One JSON evidence line per stage, collected by the runner from the vitest log. */
function evidence(stage: string, record: Record<string, unknown>) {
  console.log(`ECR_EVIDENCE ${JSON.stringify({ stage, ...record })}`);
}

const original = readFileSync(FIXTURE);
// A materially changed source: different bytes (a trailing comment after %%EOF),
// the same readable content, so only the source identity changes.
const changed = Buffer.concat([original, Buffer.from('\n% eightforge audit: changed source revision\n')]);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const arrayBuffer = (bytes: Buffer) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

async function upload(bytes: Buffer, version: string) {
  const identity = await persistUploadedSourceArtifactIdentity({
    admin: service, organizationId: ORG, sourceDocumentId: DOC, sourceBytes: arrayBuffer(bytes),
    storageBucket: 'documents', storagePath: 'ecr/msa.pdf', storageObjectVersion: version,
    mediaType: 'application/pdf', identityOrigin: 'upload',
  });
  expect(identity.status, JSON.stringify(identity)).not.toBe('unavailable');
  return identity as { sourceArtifactId: string; sourceSha256: string; storageObjectVersion: string };
}
/** The existing Nodes extraction of these bytes, published through A1 + A2. */
async function processDocument(bytes: Buffer, identity: { sourceArtifactId: string; sourceSha256: string; storageObjectVersion: string }, requestId: string) {
  const payload = await extractDocument(
    { id: DOC, title: 'Master services agreement', name: '01-master-services-agreement.pdf', document_type: 'contract', storage_path: 'ecr/msa.pdf' },
    arrayBuffer(bytes), 'application/pdf', '01-master-services-agreement.pdf',
    { sourceArtifactId: identity.sourceArtifactId, sourceDocumentId: DOC },
  ) as unknown as Record<string, unknown>;
  const published = await publishProcessedBlobExtraction(service, {
    documentId: DOC, organizationId: ORG, requestId, data: payload, legacyFactPayload: null,
    verifiedSource: { sourceArtifactId: identity.sourceArtifactId, sourceSha256: identity.sourceSha256,
      storageObjectVersion: identity.storageObjectVersion },
  });
  return { payload, published };
}
async function authority() {
  const { data, error } = await service.from('document_extraction_authority')
    .select('current_publication_id, preferred_extraction_id, authority_version').eq('document_id', DOC).single();
  expect(error).toBeNull();
  return data as { current_publication_id: string; preferred_extraction_id: string; authority_version: number };
}
async function normalizationGeneration() {
  const { data, error } = await service.from('source_output_generations').select('id, status, attempt_ordinal')
    .eq('document_id', DOC).eq('owner', 'normalization').order('attempt_ordinal', { ascending: false }).limit(1).single();
  expect(error).toBeNull();
  return data as { id: string; status: string };
}
async function machineEffectiveDate(extractionId: string) {
  const { data } = await service.from('document_extractions').select('data').eq('id', extractionId).single();
  return ((data as { data: { fields?: { typed_fields?: Record<string, unknown> } } }).data.fields?.typed_fields?.effective_date ?? null) as string | null;
}
async function overrides() {
  const { data, error } = await service.from('document_fact_overrides')
    .select('id, field_key, value_json, is_active, created_by, reason, reviewed_source_sha256, supersedes_override_id, request_id, created_at')
    .eq('document_id', DOC).order('created_at', { ascending: true });
  expect(error).toBeNull();
  return (data ?? []) as Array<Record<string, unknown>>;
}
async function journal() {
  const { data, error } = await service.from('activity_events').select('id, event_type, entity_id, changed_by, new_value, created_at')
    .eq('entity_id', DOC).eq('event_type', 'override_applied').order('created_at', { ascending: true });
  expect(error).toBeNull();
  return (data ?? []) as Array<{ id: string; changed_by: string; new_value: Record<string, unknown> }>;
}
async function correct(body: Record<string, unknown>) {
  const response = await correctFact(new Request(`http://localhost/api/documents/${DOC}/facts/override`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fieldKey: 'effective_date', actionType: 'correct', requestId: randomUUID(), ...body }),
  }) as never, { params: Promise.resolve({ id: DOC }) });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
/** Document Review exactly as the page builds it: document GET, newest usable blob, view model. */
async function documentReview() {
  const response = await getDocument(Object.assign(new Request(`http://localhost/api/documents/${DOC}`), {
    nextUrl: new URL(`http://localhost/api/documents/${DOC}`) }) as never, { params: Promise.resolve({ id: DOC }) });
  expect(response.status).toBe(200);
  const doc = await response.json() as Record<string, unknown> & { factOverrides: never[]; current_source_sha256: string };
  const { data: blobs } = await service.from('document_extractions').select('id, data, created_at')
    .eq('document_id', DOC).is('field_key', null).order('created_at', { ascending: false });
  const preferred = pickPreferredExtractionBlob((blobs ?? []) as never[]) as unknown as { id: string; data: Record<string, unknown>; created_at: string };
  const model = buildDocumentIntelligenceViewModel({
    currentSourceSha256: doc.current_source_sha256, documentId: DOC, documentType: 'contract',
    documentName: '01-master-services-agreement.pdf', documentTitle: 'Master services agreement', projectName: 'ECR',
    preferredExtraction: preferred, relatedDocs: [], normalizedDecisions: [], extractionGaps: [], auditNotes: [], nodeTraces: [],
    // As the page: the document's own trace (none here: no pipeline decisions ran) and its blob history.
    executionTrace: (doc.intelligence_trace ?? null) as never, extractionHistory: (blobs ?? []) as never,
    factOverrides: doc.factOverrides, factAnchors: [], factReviews: [],
    projectValidationSummary: null, projectValidationStatus: null, transactionDatasets: [], transactionRows: [], reviewedDecisionIds: [],
  } as never);
  // The contract view model folds effective_date into its executed_date fact
  // (documentIntelligenceViewModel.ts alias rule), so the page shows the
  // correction there. Project Truth and the Validator keep effective_date.
  const fact = model.facts.find((f) => f.fieldKey === 'executed_date') ?? null;
  if (!fact) evidence('debug_document_review_fact_keys', { keys: model.facts.map((f) => [f.fieldKey, f.displayValue, f.displaySource]) });
  return { doc, preferredId: preferred.id, fact, continuity: fact ? resolveCorrectionContinuity(fact) : null };
}
/** Project Truth exactly as the project page builds it: governed-facts route + truth sections. */
async function projectTruth() {
  const response = await getGovernedFacts(new Request(`http://localhost/api/projects/${PROJECT}/governed-facts`) as never,
    { params: Promise.resolve({ id: PROJECT }) });
  expect(response.status).toBe(200);
  const governed = await response.json() as Record<string, unknown> & { mode: string; corrections: Array<Record<string, unknown>> };
  expect(governed.mode).toBe('governed');
  const sections = resolveCanonicalProjectTruthSections({
    documents: [{ id: DOC, document_type: 'contract', name: '01-master-services-agreement.pdf', title: 'Master services agreement',
      processing_status: 'decisioned', project_id: PROJECT, created_at: '2026-12-01T00:00:00Z' }] as never,
    governedAuthority: governed as never,
  });
  const rows = sections.flatMap((section) => (section as { rows?: Array<Record<string, unknown>> }).rows ?? []);
  // Project Truth shows the governed effective date as the start of its Contract Period row.
  const effective = rows.find((row) => row.key === 'contract_period') ?? null;
  return { governed, effective, correction: governed.corrections.find((c) => c.fieldKey === 'effective_date') ?? null };
}
/**
 * The Validator's own load and execution (nothing persisted). A document whose
 * evidence is partial is admitted only through current source-bound
 * corrections; otherwise the load refuses (A2AuthorityUnavailable, fail closed)
 * and names the fields still to correct. Both outcomes are recorded.
 */
async function validator(): Promise<{ facts: Array<{ source: string; value: unknown }>; refusal: null | { status: string; correctableFieldKeys: string[] | null } }> {
  try {
    const { input } = await runProjectValidation(PROJECT);
    const facts = input.allFacts.filter((fact) => fact.document_id === DOC && fact.key === 'effective_date');
    return { facts: facts.map((fact) => ({ source: fact.source, value: fact.value })), refusal: null };
  } catch (error) {
    const refusal = error as { name?: string; status?: string; correctableFieldKeys?: string[] | null };
    if (refusal?.name !== 'A2AuthorityUnavailable') throw error;
    return { facts: [], refusal: { status: String(refusal.status), correctableFieldKeys: refusal.correctableFieldKeys ?? null } };
  }
}

describe.skipIf(!url || !secret)('extraction correction end to end: Nodes, correction, reprocess, downstream (disposable PostgREST)', () => {
  const ids: Record<string, unknown> = {};
  beforeAll(() => {
    process.env.EIGHTFORGE_A2_GUARDED_SERVING_ENABLED = 'true';
    service = client(jwt({ role: 'service_role' }));
    adminRef.current = service;
  });

  it('1-3: upload identity, real Nodes extraction and A1/A2 publication produce the machine output', async () => {
    const identity = await upload(original, 'v1');
    expect(identity.sourceSha256).toBe(sha(original));
    const { payload } = await processDocument(original, identity, 'ecr:process:1');
    const auth = await authority();
    const generation = await normalizationGeneration();
    const machine = await machineEffectiveDate(auth.preferred_extraction_id);
    const typed = (payload.fields as { typed_fields?: Record<string, unknown> }).typed_fields ?? {};
    expect(typed.effective_date).toBe(machine);
    expect(machine).toBeTruthy();
    expect(machine).not.toBe(CORRECTED);
    const { data: doc } = await service.from('documents').select('current_source_sha256, current_source_artifact_id').eq('id', DOC).single();
    expect((doc as { current_source_sha256: string }).current_source_sha256).toBe(sha(original));
    Object.assign(ids, { artifact1: identity.sourceArtifactId, publication1: auth.current_publication_id,
      extraction1: auth.preferred_extraction_id, generation1: generation.id, machine1: machine });
    evidence('original_machine_output', { source_sha256: sha(original), source_artifact_id: identity.sourceArtifactId,
      publication_id: auth.current_publication_id, preferred_extraction_id: auth.preferred_extraction_id,
      normalization_generation: generation, machine_effective_date: machine });
  });

  it('4-5: a source-bound correction through the route is recorded, journaled and effective', async () => {
    const result = await correct({ valueJson: CORRECTED, reviewedSourceSha256: sha(original),
      reason: 'Page 1 states Effective date: March 1, 2026' });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const rows = await overrides();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field_key: 'effective_date', value_json: CORRECTED, is_active: true, created_by: ACTOR,
      reviewed_source_sha256: sha(original), supersedes_override_id: null });
    const events = await journal();
    expect(events).toHaveLength(1);
    expect(events[0].new_value).toMatchObject({ override_id: rows[0].id, reviewed_source_sha256: sha(original) });
    // F-1: the journal states what the machine published for the field, with its proof state and publication.
    expect(events[0].new_value).toMatchObject({ original_machine_value: ids.machine1,
      original_machine_evidence_verdict: 'pending', original_machine_withholding_reason: 'claim_role_unproven',
      original_machine_publication_id: ids.publication1, reviewed_publication_id: ids.publication1 });
    expect(revalidationMock).toHaveBeenCalledWith(expect.objectContaining({ projectId: PROJECT, factId: rows[0].id }));
    Object.assign(ids, { override: rows[0].id, event1: events[0].id });
    const review = await documentReview();
    expect(review.fact?.displaySource).toBe('human_corrected');
    expect(review.continuity?.kind).toBe('current');
    evidence('correction_applied', { override: rows[0], journal_event: events[0], document_review: {
      fact_key: review.fact?.fieldKey, display_value: review.fact?.displayValue, machine_display: review.fact?.machineDisplay,
      display_source: review.fact?.displaySource } });
  });

  it('6-12: reprocessing the unchanged source keeps the correction effective, distinguishable and consumed downstream', async () => {
    const identity = await upload(original, 'v1');
    expect(identity.sourceArtifactId).toBe(ids.artifact1);
    await processDocument(original, identity, 'ecr:process:2');
    const auth = await authority();
    const generation = await normalizationGeneration();
    // A new publication, preferred extraction and normalization generation for the same source.
    expect(auth.current_publication_id).not.toBe(ids.publication1);
    expect(auth.preferred_extraction_id).not.toBe(ids.extraction1);
    expect(generation.id).not.toBe(ids.generation1);
    const machine = await machineEffectiveDate(auth.preferred_extraction_id);
    expect(machine).toBe(ids.machine1);
    // 7: the correction row is untouched.
    const rows = await overrides();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: ids.override, is_active: true, value_json: CORRECTED, reviewed_source_sha256: sha(original) });
    // 8-9: Document Review shows the correction as effective and the machine value separately.
    const review = await documentReview();
    expect(review.preferredId).toBe(auth.preferred_extraction_id);
    expect(review.fact?.displaySource).toBe('human_corrected');
    expect(review.fact?.humanValue).toBe(CORRECTED);
    expect(review.continuity).toMatchObject({ kind: 'current' });
    // 10: Project Truth serves the correction.
    const truth = await projectTruth();
    expect(truth.correction).toMatchObject({ overrideId: ids.override, sourceBinding: 'current', value: CORRECTED });
    expect(String(truth.effective?.value)).toMatch(/^Mar 1, 2026/);
    // 11: the Validator's input carries the operator value.
    const validated = await validator();
    evidence('validator_same_source', validated);
    if (validated.refusal) {
      // Still paused by other withheld fields: the current correction counts, so effective_date is not among them.
      expect(validated.refusal.correctableFieldKeys ?? []).not.toContain('effective_date');
    } else {
      expect(validated.facts).toContainEqual({ source: 'human_override', value: CORRECTED });
    }
    // 12: provenance is still the one journaled correction.
    const events = await journal();
    expect(events.map((event) => event.id)).toEqual([ids.event1]);
    Object.assign(ids, { publication2: auth.current_publication_id });
    evidence('same_source_reprocess', { source_sha256: sha(original), publication_id: auth.current_publication_id,
      preferred_extraction_id: auth.preferred_extraction_id, normalization_generation: generation, machine_effective_date: machine,
      correction: rows[0], document_review: { display_value: review.fact?.displayValue, machine_display: review.fact?.machineDisplay,
        human_display: review.fact?.humanDisplay, continuity: review.continuity },
      project_truth: { effective_date: truth.effective, correction: truth.correction },
      validator: validated, journal: events.map((event) => event.id) });
  });

  it('changed source: the correction is held everywhere, never silently re-applied, and re-approval restores it with provenance', async () => {
    const identity = await upload(changed, 'v2');
    expect(identity.sourceSha256).toBe(sha(changed));
    expect(identity.sourceArtifactId).not.toBe(ids.artifact1);
    await processDocument(changed, identity, 'ecr:process:3');
    const auth = await authority();
    const { data: doc } = await service.from('documents').select('current_source_sha256').eq('id', DOC).single();
    expect((doc as { current_source_sha256: string }).current_source_sha256).toBe(sha(changed));
    // The row is retained, still active in the table, but bound to the old source.
    const rows = await overrides();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: ids.override, is_active: true, reviewed_source_sha256: sha(original) });
    const review = await documentReview();
    expect(review.fact?.displaySource).not.toBe('human_corrected');
    expect(review.continuity).toMatchObject({ kind: 'held', binding: 'source_changed', canReapprove: true });
    const truth = await projectTruth();
    expect(truth.correction).toMatchObject({ overrideId: ids.override, sourceBinding: 'source_changed' });
    expect(String(truth.effective?.value)).not.toMatch(/Mar 1, 2026/);
    const validated = await validator();
    evidence('validator_changed_source', validated);
    expect(validated.facts.some((fact) => fact.source === 'human_override')).toBe(false);
    if (validated.refusal) expect(validated.refusal.correctableFieldKeys ?? []).toContain('effective_date');
    evidence('changed_source_hold', { source_sha256: sha(changed), source_artifact_id: identity.sourceArtifactId,
      publication_id: auth.current_publication_id, correction: rows[0],
      document_review: { display_value: review.fact?.displayValue, display_source: review.fact?.displaySource, continuity: review.continuity },
      project_truth: { effective_date: truth.effective, correction: truth.correction }, validator: validated });

    // A stale re-approval (against the old source) is refused; the operator's explicit re-approval on the new source restores it.
    const stale = await correct({ reapprove: true, reviewedSourceSha256: sha(original) });
    expect(stale.status).toBeGreaterThanOrEqual(400);
    const reapproved = await correct({ reapprove: true, reviewedSourceSha256: sha(changed), reason: 'Checked on the revised upload' });
    expect(reapproved.status, JSON.stringify(reapproved.body)).toBe(200);
    const after = await overrides();
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({ id: ids.override, is_active: false });
    expect(after[1]).toMatchObject({ is_active: true, value_json: CORRECTED, reviewed_source_sha256: sha(changed),
      supersedes_override_id: ids.override, created_by: ACTOR });
    const events = await journal();
    expect(events).toHaveLength(2);
    expect(events[1].new_value).toMatchObject({ override_id: after[1].id, reviewed_source_sha256: sha(changed),
      original_machine_publication_id: auth.current_publication_id, reviewed_publication_id: auth.current_publication_id });
    expect(events[1].new_value.original_machine_value).toBe(ids.machine1);
    const reviewAfter = await documentReview();
    expect(reviewAfter.fact?.displaySource).toBe('human_corrected');
    const truthAfter = await projectTruth();
    expect(truthAfter.correction).toMatchObject({ overrideId: after[1].id, sourceBinding: 'current', value: CORRECTED });
    expect(String(truthAfter.effective?.value)).toMatch(/^Mar 1, 2026/);
    const validatedAfter = await validator();
    evidence('validator_after_reapproval', validatedAfter);
    if (validatedAfter.refusal) {
      expect(validatedAfter.refusal.correctableFieldKeys ?? []).not.toContain('effective_date');
    } else {
      expect(validatedAfter.facts).toContainEqual({ source: 'human_override', value: CORRECTED });
    }
    evidence('changed_source_reapproval', { stale_reapproval: stale, reapproved_override: after[1], superseded: after[0],
      journal: events.map((event) => ({ id: event.id, override_id: event.new_value.override_id,
        reviewed_source_sha256: event.new_value.reviewed_source_sha256 })),
      document_review: { display_value: reviewAfter.fact?.displayValue, display_source: reviewAfter.fact?.displaySource },
      project_truth: { effective_date: truthAfter.effective }, validator: validatedAfter });
  });
});
