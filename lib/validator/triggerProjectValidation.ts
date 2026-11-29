import { createHash } from 'node:crypto';
import { after } from 'next/server';
import { canonicalJson, hashCanonicalJson } from '@/lib/canonical/publication/projectTruthPublicationIdentity';
import { buildProjectTruthAuthorityMetadata } from '@/lib/canonical/authority/canonicalExecutionContext';
import { readCanonicalAuthorityComparisonEnabled } from '@/lib/canonical/comparison/authorityComparisonFlag';
import { persistAuthorityComparison } from '@/lib/canonical/comparison/authorityComparisonPersistence';
import { runProjectTruthAuthorityComparison } from '@/lib/canonical/comparison/runProjectTruthAuthorityComparison';
import { scheduleCanonicalProjectTruthShadowPublication } from '@/lib/canonical/publication/publishProjectTruthShadow';
import {
  type ProjectDocumentPrecedenceSnapshot,
} from '@/lib/server/documentPrecedence';
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { A2AuthorityUnavailable } from '@/lib/server/guardedA2FactRead';
import { observeDeploymentIdentity } from '@/lib/server/deploymentIdentity';
import {
  MAX_VALIDATION_LOAD_ATTEMPTS,
  ValidationInputsChangedError,
} from '@/lib/validator/validationInputsFence';
import {
  failAdmittedValidationRun,
  persistValidationRun,
  RULE_VERSION,
} from '@/lib/validator/persistValidationRun';
import { validatorRuleCatalogueFingerprint } from '@/lib/validator/ruleCatalogueFingerprint';
import {
  buildValidatorInputFromSourceSnapshot,
  executeProjectValidation,
  loadValidatorSourceSnapshot,
  runProjectValidation,
  type ValidatorSourceSnapshot,
} from '@/lib/validator/projectValidator';
import type { ProjectValidatorInput } from '@/lib/validator/shared';
import type { ValidationTriggerSource } from '@/types/validator';
import type { ValidationTriggerEntity } from '@/lib/validator/validationTriggerAttribution';
import { reportValidatorFreshnessShadow } from '@/lib/validator/validatorFreshnessAudit';

const DEBOUNCE_WINDOW_MS = 30_000;
const LARGE_PROJECT_RECORD_THRESHOLD = 500;

function requireAdminClient() {
  const admin = getSupabaseAdmin();
  if (!admin) {
    throw new Error('Server validation client is not configured.');
  }

  return admin;
}

async function hasRecentInFlightRun(projectId: string): Promise<boolean> {
  const admin = requireAdminClient();
  const threshold = new Date(Date.now() - DEBOUNCE_WINDOW_MS).toISOString();
  const { data, error } = await admin
    .from('project_validation_runs')
    .select('id')
    .eq('project_id', projectId)
    .in('status', ['pending', 'running'])
    .gte('run_at', threshold)
    .limit(1);

  if (error) {
    throw new Error(`Failed to load recent validation runs: ${error.message}`);
  }

  return (data?.length ?? 0) > 0;
}

async function loadLastCompletedSnapshotHash(
  projectId: string,
): Promise<string | null> {
  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('project_validation_runs')
    .select('inputs_snapshot_hash')
    .eq('project_id', projectId)
    .eq('status', 'complete')
    .order('run_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load last completed validation run: ${error.message}`);
  }

  return data?.inputs_snapshot_hash ?? null;
}

type ProjectDocumentInputSnapshot = {
  id: string;
  processed_at?: string | null;
  intelligence_trace?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringFromRecord(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return null;
}

function numberFromRecord(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const parsed = Number.parseFloat(value.replace(/[$,]/g, ''));
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function contractTraceFingerprint(document: ProjectDocumentInputSnapshot): unknown {
  const trace = asRecord(document.intelligence_trace);
  const contractAnalysis = asRecord(trace?.contract_analysis);
  if (!contractAnalysis) {
    return {
      id: document.id,
      contract_analysis: null,
    };
  }

  const pricingModel = asRecord(contractAnalysis.pricing_model);
  const rows = Array.isArray(contractAnalysis.rate_schedule_rows)
    ? contractAnalysis.rate_schedule_rows
      .map((value) => asRecord(value))
      .filter((value): value is Record<string, unknown> => value != null)
      .map((row) => ({
        row_id: stringFromRecord(row, ['row_id', 'id']),
        source_kind: stringFromRecord(row, ['source_kind']),
        category: stringFromRecord(row, ['category', 'source_category', 'material_type']),
        description: stringFromRecord(row, ['description', 'scope']),
        unit: stringFromRecord(row, ['unit', 'unit_type']),
        rate: numberFromRecord(row, ['rate_amount', 'rate']),
        page: numberFromRecord(row, ['page', 'source_page']),
        confidence: stringFromRecord(row, ['confidence']),
        authoredValueCorrection: row.authoredValueCorrection === true,
      }))
      .sort((left, right) =>
        `${left.page ?? ''}:${left.row_id ?? ''}:${left.rate ?? ''}`.localeCompare(
          `${right.page ?? ''}:${right.row_id ?? ''}:${right.rate ?? ''}`,
          'en-US',
        ),
      )
    : [];

  return {
    id: document.id,
    contract_analysis: {
      rate_schedule_present: asRecord(pricingModel?.rate_schedule_present)?.value ?? null,
      rate_schedule_rows: rows,
    },
  };
}

/** Hash only resolved validation inputs and stable authority identity, not write timestamps. */
export function buildEffectiveValidationInputDigest(input: ProjectValidatorInput): string {
  const stableRows = (rows: readonly Record<string, unknown>[]) => rows
    .map(({ created_at: _createdAt, updated_at: _updatedAt, processed_at: _processedAt, ...row }) =>
      canonicalJson(row))
    .sort((left, right) => left.localeCompare(right, 'en-US'));
  const authority = input.projectTruthAuthority;
  return hashCanonicalJson({
    authority: authority ? {
      mode: authority.authorityMode,
      status: authority.assemblyStatus,
      registryDigest: authority.registryDigest,
      sourceArtifactSnapshotDigest: authority.sourceArtifactSnapshotDigest,
      coverage: authority.validatorProjection?.coverage ?? null,
    } : null,
    facts: stableRows(input.allFacts.map((fact) => ({
      id: fact.id, document_id: fact.document_id, key: fact.key,
      value: fact.value, source: fact.source, field_type: fact.field_type,
      evidence: fact.evidence,
    }))),
    transactions: stableRows(input.transactionData?.rows ?? []),
    datasets: stableRows(input.transactionData?.datasets ?? []),
    mobileTickets: stableRows(input.mobileTickets),
    loadTickets: stableRows(input.loadTickets),
    invoices: stableRows(input.invoices),
    invoiceLines: stableRows(input.invoiceLines),
    rates: stableRows(input.factLookups.rateScheduleItems),
    rules: stableRows([...input.ruleStateByRuleId.values()].map((rule) => ({
      rule_id: rule.rule_id, enabled: rule.enabled,
      tolerance_override: rule.tolerance_override, muted_until: rule.muted_until,
    }))),
  });
}

export function buildValidationInputsSnapshotHash(params: {
  ticketCount: number;
  factCount: number;
  documentSnapshots: readonly ProjectDocumentInputSnapshot[];
  precedenceFingerprint: string;
  validationPhase: string | null;
  effectiveInputsDigest?: string | null;
}): string {
  return createHash('sha1')
    .update(JSON.stringify({
      ticketCount: params.ticketCount,
      factCount: params.factCount,
      documentCount: params.documentSnapshots.length,
      documents: params.documentSnapshots
        .map(contractTraceFingerprint)
        .sort((left, right) => {
          const leftId = asRecord(left)?.id;
          const rightId = asRecord(right)?.id;
          return String(leftId ?? '').localeCompare(String(rightId ?? ''), 'en-US');
        }),
      precedenceFingerprint: params.precedenceFingerprint,
      validationPhase: params.validationPhase ?? 'contract_setup',
      effectiveInputsDigest: params.effectiveInputsDigest ?? null,
    }))
    .digest('hex');
}

export async function loadProjectValidationPhase(projectId: string): Promise<string | null> {
  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('projects')
    .select('validation_phase')
    .eq('id', projectId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load project validation phase: ${error.message}`);
  }

  return typeof data?.validation_phase === 'string' ? data.validation_phase : 'contract_setup';
}

export function buildDocumentPrecedenceSnapshotFingerprint(
  snapshot: ProjectDocumentPrecedenceSnapshot,
): string {
  const relationships = [...snapshot.relationships]
    .map((relationship) => ({
      source_document_id: relationship.source_document_id,
      target_document_id: relationship.target_document_id,
      relationship_type: relationship.relationship_type,
    }))
    .sort((left, right) => {
      const leftKey = `${left.source_document_id}:${left.relationship_type}:${left.target_document_id}`;
      const rightKey = `${right.source_document_id}:${right.relationship_type}:${right.target_document_id}`;
      return leftKey.localeCompare(rightKey, 'en-US');
    });

  const families = snapshot.families.map((family) => ({
    family: family.family,
    governing_document_id: family.governing_document_id ?? null,
    governing_reason: family.governing_reason ?? null,
    has_operator_override: family.has_operator_override,
    documents: family.documents.map((document) => ({
      id: document.id,
      document_subtype: document.document_subtype ?? null,
      authority_status: document.authority_status ?? null,
      effective_date: document.effective_date ?? null,
      precedence_rank: document.precedence_rank ?? null,
      operator_override_precedence: Boolean(document.operator_override_precedence),
      resolved_order: document.resolved_order,
      resolved_role: document.resolved_role,
      resolved_subtype: document.resolved_subtype,
      is_governing: document.is_governing,
      governing_document_id: document.governing_document_id ?? null,
    })),
  }));

  return createHash('sha1')
    .update(JSON.stringify({ families, relationships }))
    .digest('hex');
}

type ValidationTriggerMetrics = {
  inputsSnapshotHash: string;
  relevantRecordCount: number;
  sourceSnapshot: ValidatorSourceSnapshot;
  validatorInput: ProjectValidatorInput;
};

export type TriggerProjectValidationResult =
  | {
      status: 'triggered';
      mode: 'sync' | 'background';
      inputsSnapshotHash: string;
    }
  | {
      status: 'skipped';
      reason: 'in_flight' | 'unchanged';
    }
  | {
      status: 'failed';
      error: string;
      authorityFailure?: { documentId: string; authorityStatus: string; correctableFieldKeys?: readonly string[] };
    };

/** Preserve the responsible document when guarded source loading refuses a run. */
export function validationTriggerFailure(error: unknown): Extract<TriggerProjectValidationResult, { status: 'failed' }> {
  return {
    status: 'failed',
    error: error instanceof Error ? error.message : 'Unknown validation trigger error',
    ...(error instanceof A2AuthorityUnavailable ? {
      authorityFailure: { documentId: error.documentId, authorityStatus: error.status,
        ...(error.correctableFieldKeys ? { correctableFieldKeys: error.correctableFieldKeys } : {}) },
    } : {}),
  };
}

export type TriggerProjectValidationOptions = {
  force?: boolean;
  triggerEntity?: ValidationTriggerEntity;
  admitPrecedenceRun?: boolean;
};

export function shouldSkipUnchangedValidationInputs(params: {
  lastCompletedSnapshotHash: string | null;
  inputsSnapshotHash: string;
  force?: boolean;
}): boolean {
  return (
    !params.force &&
    params.lastCompletedSnapshotHash != null &&
    params.lastCompletedSnapshotHash === params.inputsSnapshotHash
  );
}

async function loadValidationTriggerMetrics(
  projectId: string,
): Promise<ValidationTriggerMetrics> {
  const sourceSnapshot = await loadValidatorSourceSnapshot(projectId);
  const effectiveInput = buildValidatorInputFromSourceSnapshot(sourceSnapshot);
  const ticketCount = sourceSnapshot.mobileTickets.length + sourceSnapshot.loadTickets.length;
  const factCount = effectiveInput.allFacts.length + sourceSnapshot.documentRelationships.length;

  return {
    inputsSnapshotHash: buildValidationInputsSnapshotHash({
      ticketCount,
      factCount,
      documentSnapshots: sourceSnapshot.documents,
      precedenceFingerprint: buildDocumentPrecedenceSnapshotFingerprint({
        documents: [],
        relationships: sourceSnapshot.documentRelationships,
        families: sourceSnapshot.precedenceFamilies,
      }),
      validationPhase: sourceSnapshot.validationPhase,
      effectiveInputsDigest: buildEffectiveValidationInputDigest(effectiveInput),
    }),
    relevantRecordCount: ticketCount,
    sourceSnapshot,
    validatorInput: effectiveInput,
  };
}

/**
 * V1 operator authority integrity (S4): the project's current validation
 * inputs hash, computed exactly as a trigger computes it. Throws when the inputs
 * cannot be loaded (e.g. the strict loader refuses an incomplete source), in
 * which case no earlier approval can be current.
 */
export async function loadCurrentValidationInputsSnapshotHash(projectId: string): Promise<string> {
  return (await loadValidationTriggerMetrics(projectId)).inputsSnapshotHash;
}

export async function runValidationFlow(params: {
  projectId: string;
  source: ValidationTriggerSource;
  userId?: string;
  inputsSnapshotHash: string;
  triggerEntity?: ValidationTriggerEntity;
  sourceSnapshot?: ValidatorSourceSnapshot;
  validatorInput?: ProjectValidatorInput;
  admittedRunId?: string;
  /** V1-R1: the ownership token returned when the admitted run was claimed. */
  admittedLeaseToken?: string;
}): Promise<void> {
  const freshnessAuditTask = reportValidatorFreshnessShadow(params.projectId).catch((error) => {
    console.error('[validatorFreshnessAudit] non-fatal audit failure', {
      mode: 'shadow',
      blocking: false,
      projectId: params.projectId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  try {
    after(freshnessAuditTask);
  } catch (error) {
    console.error('[validatorFreshnessAudit] non-fatal lifecycle registration failure', {
      mode: 'shadow',
      blocking: false,
      projectId: params.projectId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (Boolean(params.sourceSnapshot) !== Boolean(params.validatorInput)) {
    throw new Error('Prepared validation input and source snapshot must travel together');
  }
  // V1 R-3: if the completion boundary refuses because the inputs changed after
  // they were read, the result is discarded (the run is recorded failed) and an
  // ordinary run is re-executed on a freshly loaded snapshot and hash, a
  // bounded number of times. An admitted run is not retried: its reservation
  // is bound to the admitted inputs hash, so it fails through its owner.
  let prepared = params.sourceSnapshot && params.validatorInput
    ? { sourceSnapshot: params.sourceSnapshot, validatorInput: params.validatorInput, inputsSnapshotHash: params.inputsSnapshotHash }
    : null;
  let inputsSnapshotHash = params.inputsSnapshotHash;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await executeAndPersistValidation({ ...params, inputsSnapshotHash, prepared });
      return;
    } catch (error) {
      const retryable = error instanceof ValidationInputsChangedError && error.reason === 'inputs_changed'
        && !params.admittedRunId && attempt < MAX_VALIDATION_LOAD_ATTEMPTS;
      if (!retryable) throw error;
      const metrics = await loadValidationTriggerMetrics(params.projectId);
      prepared = {
        sourceSnapshot: metrics.sourceSnapshot,
        validatorInput: metrics.validatorInput,
        inputsSnapshotHash: metrics.inputsSnapshotHash,
      };
      inputsSnapshotHash = metrics.inputsSnapshotHash;
    }
  }
}

async function executeAndPersistValidation(params: Parameters<typeof runValidationFlow>[0] & {
  prepared: { sourceSnapshot: ValidatorSourceSnapshot; validatorInput: ProjectValidatorInput; inputsSnapshotHash: string } | null;
}): Promise<void> {
  const { result, input, sourceSnapshot } = params.prepared
    ? {
      ...executeProjectValidation(params.prepared.validatorInput),
      sourceSnapshot: params.prepared.sourceSnapshot,
    }
    : await runProjectValidation(params.projectId);
  // The execution context assembled during validation carries the authority
  // identity. It is threaded here rather than recomputed, so the persisted
  // metadata describes the exact registry that governed this run.
  const authorityMetadata = input.projectTruthAuthority
    ? buildProjectTruthAuthorityMetadata(input.projectTruthAuthority)
    : null;
  const persisted = await persistValidationRun(
    params.projectId,
    result,
    params.source,
    params.userId,
    params.inputsSnapshotHash,
    params.triggerEntity,
    authorityMetadata,
    params.admittedRunId,
    params.admittedLeaseToken,
    // V1 R-3: the revision of the validated snapshot (read first and confirmed
    // unchanged after the last input read). Absent, the run cannot complete.
    sourceSnapshot?.project?.authority_input_revision ?? null,
  );
  scheduleCanonicalProjectTruthShadowPublication({
    projectId: params.projectId,
    runId: persisted.runId,
    triggerSource: params.source,
    inputsSnapshotHash: params.inputsSnapshotHash,
    validatorInput: input,
    effectiveResult: persisted.effectiveResult,
    persistedFindings: persisted.persistedFindings,
  });
  // ── Non-serving authority comparison (amendment A15) ──────────────────────
  // Runs LAST, after the serving result is already persisted and publication is
  // already scheduled, and reuses the snapshot this execution already loaded so
  // the comparison adds no database read. `result` and `persisted` are not passed
  // in and are not touched: the comparison re-derives both authorities from the
  // frozen snapshot so it cannot influence — or be mistaken for — the serving
  // result. Disabled by default; failure is swallowed by design.
  await runNonServingAuthorityComparison({
    projectId: params.projectId,
    sourceSnapshot,
  });
}

/**
 * Executes and records the shadow comparison, absorbing every failure.
 *
 * This function may not throw. A comparison is advisory, so a comparator fault
 * must never fail a validation run that has already produced and persisted a
 * serving result. That is why the comparison is invoked here rather than inside
 * `runProjectValidation`: by this point the serving path is complete and there is
 * nothing left for a comparison failure to corrupt.
 */
async function runNonServingAuthorityComparison(params: {
  projectId: string;
  sourceSnapshot: ValidatorSourceSnapshot;
}): Promise<void> {
  try {
    if (!readCanonicalAuthorityComparisonEnabled(params.projectId)) return;
    const outcome = await runProjectTruthAuthorityComparison(params.projectId, {
      sourceSnapshot: params.sourceSnapshot,
    });
    const persistence = await persistAuthorityComparison({ outcome });
    if (persistence.status === 'failed') {
      console.error('[authorityComparison] non-fatal comparison persistence failure', {
        blocking: false,
        projectId: params.projectId,
        comparisonStatus: outcome.comparisonStatus,
        reason: persistence.reason,
      });
      return;
    }
    console.info('[authorityComparison] recorded non-serving comparison', {
      projectId: params.projectId,
      comparisonStatus: outcome.comparisonStatus,
      persistence: persistence.status,
    });
  } catch (error) {
    console.error('[authorityComparison] non-fatal comparison failure', {
      blocking: false,
      projectId: params.projectId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function logValidationRunRequested(params: {
  projectId: string;
  organizationId: string;
  source: ValidationTriggerSource;
  userId?: string;
  inputsSnapshotHash: string;
  mode: 'sync' | 'background';
  triggerEntity?: ValidationTriggerEntity;
}): Promise<void> {
  const activityResult = await logActivityEvent({
    organization_id: params.organizationId,
    project_id: params.projectId,
    entity_type: 'project',
    entity_id: params.projectId,
    event_type: 'validation_run_requested',
    changed_by: params.userId ?? null,
    new_value: {
      trigger_source: params.source,
      request_mode: params.mode,
      inputs_snapshot_hash: params.inputsSnapshotHash,
      trigger_entity_type: params.triggerEntity?.trigger_entity_type ?? null,
      trigger_entity_id: params.triggerEntity?.trigger_entity_id ?? null,
    },
  });

  if (!activityResult.ok) {
    console.error('[triggerProjectValidation] failed to log validation request', {
      projectId: params.projectId,
      source: params.source,
      error: activityResult.error,
    });
  }
}

function startBackgroundValidation(params: {
  projectId: string;
  source: ValidationTriggerSource;
  userId?: string;
  inputsSnapshotHash: string;
  triggerEntity?: ValidationTriggerEntity;
  sourceSnapshot?: ValidatorSourceSnapshot;
  validatorInput?: ProjectValidatorInput;
  admittedRunId?: string;
}) {
  // Start immediately on the current tick instead of deferring with a timer.
  // Most trigger points are request-scoped handlers, so this keeps the work
  // fire-and-forget while reducing the chance that the runtime drops it before
  // validation begins.
  const task = (async () => {
    try {
      await completeValidationDispatch(params);
    } catch (error) {
      console.error('[triggerProjectValidation] background validation failed', {
        projectId: params.projectId,
        source: params.source,
        userId: params.userId ?? null,
        error,
      });
    }
  })();
  if (params.admittedRunId) retainPrecedenceValidation(task);
}

// Keep the asynchronous precedence follow-up alive in a Next request context.
// In a direct worker or test invocation the promise continues on its own.
export function retainPrecedenceValidation(task: Promise<unknown>): void {
  try {
    after(task);
  } catch {
    // No request lifecycle is available to register.
  }
}

async function completeValidationDispatch(params: Parameters<typeof runValidationFlow>[0]): Promise<void> {
  // V1-R1: the worker claims its reservation and receives an ownership token
  // with a bounded lease. Every later write is fenced by that token.
  let leaseToken: string | null = null;
  try {
    if (params.admittedRunId) {
      const { data, error } = await requireAdminClient().rpc('claim_precedence_validation_run', {
        p_project_id: params.projectId,
        p_run_id: params.admittedRunId,
      });
      if (error) throw new Error('Failed to start admitted validation: ' + error.message);
      if (typeof data !== 'string' || data.length === 0) {
        throw new Error('Precedence validation reservation was superseded');
      }
      leaseToken = data;
    }
    await runValidationFlow({ ...params, ...(leaseToken ? { admittedLeaseToken: leaseToken } : {}) });
  } catch (error) {
    if (params.admittedRunId) {
      await failAdmittedValidationRun(params.projectId, params.admittedRunId, leaseToken);
    }
    throw error;
  }
}

async function admitPrecedenceValidation(params: {
  organizationId: string;
  projectId: string;
  userId?: string;
  inputsSnapshotHash: string;
  mode: 'sync' | 'background';
}): Promise<{ status: 'admitted'; run_id: string } | { status: 'in_flight' | 'unchanged' }> {
  const deployment = observeDeploymentIdentity();
  const { data, error } = await requireAdminClient().rpc('admit_document_precedence_validation', {
    p_organization_id: params.organizationId,
    p_project_id: params.projectId,
    p_actor_id: params.userId ?? null,
    p_inputs_snapshot_hash: params.inputsSnapshotHash,
    p_request_mode: params.mode,
    p_rule_version: RULE_VERSION,
    p_deployment_revision: deployment.deployment_revision,
    p_deployment_environment: deployment.deployment_environment,
    p_rule_catalogue_fingerprint: validatorRuleCatalogueFingerprint(),
  });
  if (error) throw new Error('Failed to admit precedence validation: ' + error.message);
  if (data?.status === 'in_flight' || data?.status === 'unchanged') return { status: data.status };
  if (data?.status === 'admitted' && typeof data.run_id === 'string') {
    return { status: 'admitted', run_id: data.run_id };
  }
  throw new Error('Precedence validation admission did not return an outcome');
}

export async function triggerProjectValidation(
  projectId: string,
  source: ValidationTriggerSource,
  userId?: string,
  options: TriggerProjectValidationOptions = {},
): Promise<TriggerProjectValidationResult> {
  try {
    if (await hasRecentInFlightRun(projectId)) {
      return {
        status: 'skipped',
        reason: 'in_flight',
      };
    }

    const triggerMetrics = await loadValidationTriggerMetrics(projectId);
    const lastCompletedSnapshotHash = await loadLastCompletedSnapshotHash(projectId);

    if (shouldSkipUnchangedValidationInputs({
      lastCompletedSnapshotHash,
      inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
      force: options.force,
    })) {
      return {
        status: 'skipped',
        reason: 'unchanged',
      };
    }

    if (options.admitPrecedenceRun && source === 'relationship_change') {
      const mode = triggerMetrics.relevantRecordCount > LARGE_PROJECT_RECORD_THRESHOLD ? 'background' : 'sync';
      const admission = await admitPrecedenceValidation({
        projectId,
        organizationId: triggerMetrics.sourceSnapshot.project.organization_id,
        userId,
        inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
        mode,
      });
      if (admission.status !== 'admitted') {
        return { status: 'skipped', reason: admission.status };
      }
      const dispatch = {
        projectId, source, userId,
        inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
        sourceSnapshot: triggerMetrics.sourceSnapshot,
        validatorInput: triggerMetrics.validatorInput,
        admittedRunId: admission.run_id,
      };
      if (mode === 'background') startBackgroundValidation(dispatch);
      else await completeValidationDispatch(dispatch);
      return { status: 'triggered', mode, inputsSnapshotHash: triggerMetrics.inputsSnapshotHash };
    }

    if (triggerMetrics.relevantRecordCount > LARGE_PROJECT_RECORD_THRESHOLD) {
      await logValidationRunRequested({
        projectId,
        organizationId: triggerMetrics.sourceSnapshot.project.organization_id,
        source,
        userId,
        inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
        mode: 'background',
        triggerEntity: options.triggerEntity,
      });
      startBackgroundValidation({
        projectId,
        source,
        userId,
        inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
        triggerEntity: options.triggerEntity,
        sourceSnapshot: triggerMetrics.sourceSnapshot,
        validatorInput: triggerMetrics.validatorInput,
      });
      return {
        status: 'triggered',
        mode: 'background',
        inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
      };
    }

    await logValidationRunRequested({
      projectId,
      organizationId: triggerMetrics.sourceSnapshot.project.organization_id,
      source,
      userId,
      inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
      mode: 'sync',
      triggerEntity: options.triggerEntity,
    });
    await runValidationFlow({
      projectId,
      source,
      userId,
      inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
      triggerEntity: options.triggerEntity,
      sourceSnapshot: triggerMetrics.sourceSnapshot,
      validatorInput: triggerMetrics.validatorInput,
    });
    return {
      status: 'triggered',
      mode: 'sync',
      inputsSnapshotHash: triggerMetrics.inputsSnapshotHash,
    };
  } catch (error) {
    console.error('[triggerProjectValidation] validation trigger failed', {
      projectId,
      source,
      userId: userId ?? null,
      error,
    });
    return validationTriggerFailure(error);
  }
}
