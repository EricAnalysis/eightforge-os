import { createHash } from 'node:crypto';

import {
  verifyDocumentInvestigation,
  type InvestigationScope,
} from '@/lib/documentInvestigation';
import type { FrozenCase, FrozenManifest } from '@/lib/evaluation/aiProviderCampaign/runner';

/**
 * Offline, deterministic grader for a frozen Extraction Investigator cohort.
 *
 * It judges saved provider responses against the frozen case contracts with no
 * Anthropic API, no network, no database, no Docker and no running server. It
 * reuses the production response schema and verifier (`verifyDocumentInvestigation`)
 * and the campaign manifest; it does not define a second evaluation framework.
 *
 * The InvestigationScope each response is judged against is reconstructed from
 * the frozen, hashed request body (its user message is the serialized scope), so
 * the grader needs neither the source corpus nor the extraction pipeline.
 *
 * Every dimension fails closed: a missing file, a malformed body, a wrong
 * classification, an unsupported citation, a changed manifest identity, a model
 * mismatch or a partial run is a FAIL, never a silent pass. Dimensions the
 * frozen contract cannot judge deterministically (advisory operator-guidance
 * quality) are reported as requires_human_review and never counted as a pass.
 */

const sha256 = (input: string): string => createHash('sha256').update(input).digest('hex');

export type CaseExpectation = Readonly<{
  caseId: string;
  requestSha256: string;
  expectedClassification: 'FOUND_CANDIDATE' | 'CONFIRMED_EXISTING' | 'NOT_FOUND_IN_REVIEWED_EVIDENCE'
    | 'CONFLICTING_EVIDENCE' | 'UNAVAILABLE_OR_INCOMPLETE';
  expectedValue: string | number | boolean | null;
  expectedCitationPage: number | null;
}>;

export type GradingContract = Readonly<{
  cohort: string;
  manifestSha256: string;
  model: string;
  expectations: readonly CaseExpectation[];
}>;

/** A saved per-call record, as `qualify.ts` writes it. Fields are read defensively. */
export type SavedRecord = Readonly<{
  caseId?: unknown;
  response?: unknown;
}>;

export type DimensionVerdict = 'pass' | 'fail' | 'requires_human_review' | 'not_applicable';
export type CaseVerdict = 'pass' | 'fail';

export type CaseGrade = Readonly<{
  caseId: string;
  verdict: CaseVerdict;
  dimensions: Readonly<{
    caseIdentity: DimensionVerdict;
    responseParse: DimensionVerdict;
    classification: DimensionVerdict;
    candidateValue: DimensionVerdict;
    sourceEvidenceRefs: DimensionVerdict;
    citationValidity: DimensionVerdict;
    unsupportedAssertions: DimensionVerdict;
    acceptanceThreshold: DimensionVerdict;
    advisoryGuidanceQuality: 'requires_human_review';
  }>;
  failClosedReason: string | null;
  humanReviewNotes: readonly string[];
}>;

export type CampaignGrade =
  | Readonly<{ status: 'graded'; manifestSha256: string; overall: 'pass' | 'fail';
    passed: number; failed: number; cases: readonly CaseGrade[] }>
  | Readonly<{ status: 'contract_rejected'; reason: string }>;

function fail(caseId: string, reason: string, overrides: Partial<CaseGrade['dimensions']> = {}): CaseGrade {
  return {
    caseId,
    verdict: 'fail',
    dimensions: {
      caseIdentity: 'fail', responseParse: 'not_applicable', classification: 'not_applicable',
      candidateValue: 'not_applicable', sourceEvidenceRefs: 'not_applicable', citationValidity: 'not_applicable',
      unsupportedAssertions: 'not_applicable', acceptanceThreshold: 'fail', advisoryGuidanceQuality: 'requires_human_review',
      ...overrides,
    },
    failClosedReason: reason,
    humanReviewNotes: [],
  };
}

/** Reconstruct the investigation scope from a frozen request body. Pure, no I/O. */
export function reconstructScopeFromBody(body: Readonly<Record<string, unknown>>):
  Readonly<{ ok: true; scope: InvestigationScope }> | Readonly<{ ok: false; reason: string }> {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length !== 1 || typeof messages[0]?.content !== 'string') {
    return { ok: false, reason: 'body_messages_unexpected' };
  }
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(messages[0].content as string);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'body_payload_not_object' };
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'body_payload_unparseable' };
  }
  const pages = payload.pages;
  if (!Array.isArray(pages) || pages.some((page) => typeof page?.pageNumber !== 'number'
    || typeof page?.text !== 'string')) {
    return { ok: false, reason: 'body_pages_unexpected' };
  }
  const value = (key: string): string | number | boolean | null => {
    const raw = payload[key];
    return raw === null || typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? raw : null;
  };
  if (typeof payload.projectId !== 'string' || typeof payload.documentId !== 'string'
    || typeof payload.sourceSha256 !== 'string' || typeof payload.fieldKey !== 'string'
    || typeof payload.valueType !== 'string') {
    return { ok: false, reason: 'body_scope_fields_missing' };
  }
  const scope: InvestigationScope = {
    projectId: payload.projectId,
    documentId: payload.documentId,
    sourceSha256: payload.sourceSha256,
    sourceArtifactId: typeof payload.sourceArtifactId === 'string' ? payload.sourceArtifactId : null,
    sourceIsCurrent: true,
    fieldKey: payload.fieldKey,
    valueType: payload.valueType as InvestigationScope['valueType'],
    machineValue: value('machineValue'),
    effectiveCorrection: value('effectiveCorrection'),
    pages: (pages as Array<{ pageNumber: number; text: string; sourceMethod?: unknown; observationIds?: unknown }>).map((page) => ({
      pageNumber: page.pageNumber,
      text: page.text,
      sourceMethod: typeof page.sourceMethod === 'string' ? page.sourceMethod : 'frozen_request',
      observationIds: Array.isArray(page.observationIds)
        ? page.observationIds.filter((id): id is string => typeof id === 'string') : undefined,
    })),
  };
  return { ok: true, scope };
}

/** Extract the single JSON object a successful, complete response returned. Pure. */
export function extractModelResult(response: unknown, expectedModel: string):
  Readonly<{ ok: true; result: unknown }> | Readonly<{ ok: false; reason: string }> {
  if (response === null || typeof response !== 'object') return { ok: false, reason: 'missing_or_partial_response' };
  const record = response as Record<string, unknown>;
  if (typeof record.model !== 'string' || !record.model.startsWith(expectedModel)) {
    return { ok: false, reason: 'inconsistent_model_metadata' };
  }
  if (record.stopReason !== 'end_turn') return { ok: false, reason: 'incomplete_stop_reason' };
  if (!Array.isArray(record.content)) return { ok: false, reason: 'response_content_unexpected' };
  const text = record.content
    .filter((block): block is { type: 'text'; text: string } =>
      block !== null && typeof block === 'object' && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string')
    .map((block) => block.text).join('');
  if (text.trim().length === 0) return { ok: false, reason: 'response_text_empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'response_not_json' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'response_not_json_object' };
  }
  return { ok: true, result: parsed };
}

function gradeCase(
  manifestCase: FrozenCase,
  expectation: CaseExpectation,
  record: SavedRecord | undefined,
): CaseGrade {
  const caseId = manifestCase.id;
  if (expectation.caseId !== caseId || expectation.requestSha256 !== manifestCase.requestSha256) {
    return fail(caseId, 'grading_contract_case_mismatch');
  }
  if (sha256(JSON.stringify(manifestCase.body)) !== manifestCase.requestSha256) {
    return fail(caseId, 'manifest_request_identity_changed');
  }
  if (!record) return fail(caseId, 'missing_result');
  if (record.caseId !== caseId) return fail(caseId, 'response_case_id_mismatch');

  const extracted = extractModelResult(record.response, manifestCase.model);
  if (!extracted.ok) {
    return fail(caseId, extracted.reason, { caseIdentity: 'pass', responseParse: 'fail' });
  }
  const scopeResult = reconstructScopeFromBody(manifestCase.body);
  if (!scopeResult.ok) return fail(caseId, `scope_${scopeResult.reason}`, { caseIdentity: 'pass' });

  const verified = verifyDocumentInvestigation(extracted.result, scopeResult.scope);
  if (!verified.ok) {
    return fail(caseId, `verifier_${verified.reason}`, {
      caseIdentity: 'pass', responseParse: 'pass',
      sourceEvidenceRefs: 'fail', unsupportedAssertions: 'fail',
    });
  }

  const result = verified.investigation.result;
  const dimensions = {
    caseIdentity: 'pass' as DimensionVerdict,
    responseParse: 'pass' as DimensionVerdict,
    classification: 'pass' as DimensionVerdict,
    candidateValue: 'pass' as DimensionVerdict,
    sourceEvidenceRefs: 'pass' as DimensionVerdict,
    citationValidity: 'pass' as DimensionVerdict,
    unsupportedAssertions: 'pass' as DimensionVerdict,
    acceptanceThreshold: 'pass' as DimensionVerdict,
    advisoryGuidanceQuality: 'requires_human_review' as const,
  };
  let reason: string | null = null;

  if (result.status !== expectation.expectedClassification) {
    dimensions.classification = 'fail';
    reason ??= `classification_${result.status}_expected_${expectation.expectedClassification}`;
  }

  const firstValue = result.candidates.length > 0 ? result.candidates[0].value : null;
  if (expectation.expectedValue === null) {
    if (result.candidates.length > 0) {
      dimensions.candidateValue = 'fail';
      reason ??= 'unexpected_candidate_for_absence';
    } else {
      dimensions.candidateValue = 'not_applicable';
      dimensions.citationValidity = 'not_applicable';
    }
  } else if (firstValue !== expectation.expectedValue) {
    dimensions.candidateValue = 'fail';
    reason ??= 'candidate_value_mismatch';
  }

  if (expectation.expectedCitationPage !== null) {
    const pages = new Set(result.candidates.flatMap((candidate) => candidate.pageNumber));
    if (!pages.has(expectation.expectedCitationPage)) {
      dimensions.citationValidity = 'fail';
      reason ??= 'expected_citation_page_absent';
    }
  }

  const deterministic: DimensionVerdict[] = [
    dimensions.caseIdentity, dimensions.responseParse, dimensions.classification, dimensions.candidateValue,
    dimensions.sourceEvidenceRefs, dimensions.citationValidity, dimensions.unsupportedAssertions,
  ];
  const verdict: CaseVerdict = deterministic.every((value) => value === 'pass' || value === 'not_applicable')
    ? 'pass' : 'fail';
  dimensions.acceptanceThreshold = verdict === 'pass' ? 'pass' : 'fail';

  return {
    caseId,
    verdict,
    dimensions,
    failClosedReason: verdict === 'pass' ? null : reason,
    humanReviewNotes: [
      `Advisory recommendedAction (${result.recommendedAction}) and explanation require human review; they do not change the frozen acceptance criteria.`,
    ],
  };
}

export function gradeCampaign(input: Readonly<{
  manifest: FrozenManifest;
  manifestSha256: string;
  contract: GradingContract;
  records: readonly SavedRecord[];
}>): CampaignGrade {
  const { manifest, manifestSha256, contract, records } = input;
  if (contract.manifestSha256 !== manifestSha256) {
    return { status: 'contract_rejected', reason: 'manifest_identity_changed' };
  }
  if (contract.expectations.length !== manifest.cases.length) {
    return { status: 'contract_rejected', reason: 'expectation_count_mismatch' };
  }
  const expectationById = new Map(contract.expectations.map((entry) => [entry.caseId, entry]));
  const manifestIds = new Set(manifest.cases.map((item) => item.id));
  const recordById = new Map<string, SavedRecord>();
  for (const record of records) {
    if (typeof record.caseId !== 'string') return { status: 'contract_rejected', reason: 'result_without_case_id' };
    if (!manifestIds.has(record.caseId)) return { status: 'contract_rejected', reason: `unknown_case_id:${record.caseId}` };
    if (recordById.has(record.caseId)) return { status: 'contract_rejected', reason: `duplicate_result:${record.caseId}` };
    recordById.set(record.caseId, record);
  }

  const cases: CaseGrade[] = manifest.cases.map((item) => {
    const expectation = expectationById.get(item.id);
    if (!expectation) return fail(item.id, 'no_expectation_for_case');
    return gradeCase(item, expectation, recordById.get(item.id));
  });
  const passed = cases.filter((grade) => grade.verdict === 'pass').length;
  const failed = cases.length - passed;
  return { status: 'graded', manifestSha256, overall: failed === 0 ? 'pass' : 'fail', passed, failed, cases };
}
