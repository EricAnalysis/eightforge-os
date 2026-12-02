import type { SupabaseClient } from '@supabase/supabase-js';
import { readScopedProjectFacts, readScopedProjectCorrections } from '@/lib/server/governedScopedFactRead';
import { readDocumentDiagnostics } from '@/lib/server/documentDiagnosticsRead';
import { readResolutionQueue } from '@/lib/server/resolutionQueueRead';
import { readDocumentInvestigationSource } from '@/lib/server/documentInvestigationRead';

/** Server-owned read tools. Model arguments never contain an organization ID. */
export const FORGEWING_READ_TOOLS = Object.freeze([
  { name: 'list_projects', description: 'Page through projects in the current operator organization.', input_schema: { type: 'object', properties: { offset: { type: 'integer', minimum: 0, maximum: 10000 } }, additionalProperties: false } },
  { name: 'list_documents', description: 'Page through documents for an accessible project, including processing state.', input_schema: { type: 'object', properties: { project_id: { type: 'string' }, offset: { type: 'integer', minimum: 0, maximum: 10000 } }, required: ['project_id'], additionalProperties: false } },
  { name: 'read_project_truth', description: 'Read governed current project facts, source publication status, withheld facts, and correction history. A partial or nonserving read is not proof of absence.', input_schema: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'], additionalProperties: false } },
  { name: 'read_validation', description: 'Read the latest validation attempt and its findings for an accessible project.', input_schema: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'], additionalProperties: false } },
  { name: 'read_document_diagnostics', description: 'Read extraction and processing diagnostics for a document in an accessible project.', input_schema: { type: 'object', properties: { project_id: { type: 'string' }, document_id: { type: 'string' } }, required: ['project_id', 'document_id'], additionalProperties: false } },
  { name: 'read_document_field_evidence', description: 'Read current-source physical page text and correction state for a supported scalar field in an accessible document. Coverage is bounded.', input_schema: { type: 'object', properties: { project_id: { type: 'string' }, document_id: { type: 'string' }, field_key: { type: 'string' } }, required: ['project_id', 'document_id', 'field_key'], additionalProperties: false } },
  { name: 'read_resolution_cases', description: 'Read current operator resolution cases and their supported action kinds for an accessible project.', input_schema: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'], additionalProperties: false } },
  { name: 'read_project_audit', description: 'Read recent project-scoped audit events. This bounded result does not claim complete historical coverage.', input_schema: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'], additionalProperties: false } },
] as const);

export type ForgewingReadToolName = typeof FORGEWING_READ_TOOLS[number]['name'];
export type ForgewingToolScope = Readonly<{ admin: SupabaseClient; organizationId: string }>;

function argument(input: unknown, key: string): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null;
}

function offset(input: unknown): number | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 0;
  const value = (input as Record<string, unknown>).offset;
  if (value === undefined) return 0;
  return Number.isInteger(value) && typeof value === 'number' && value >= 0 && value <= 10000
    ? value : null;
}

async function accessibleProject(scope: ForgewingToolScope, projectId: string) {
  const { data, error } = await scope.admin.from('projects').select('id, name, validation_status')
    .eq('organization_id', scope.organizationId).eq('id', projectId).maybeSingle();
  if (error) return { status: 'read_failed' as const };
  return data?.id === projectId ? { status: 'ok' as const, project: data } : { status: 'not_found' as const };
}

/**
 * Every query starts from the authenticated actor's organization. A model
 * supplied project/document id is checked again before calling shared readers.
 * Output is bounded and preserves unavailable, partial and withheld states.
 */
export async function executeForgewingReadTool(
  scope: ForgewingToolScope,
  name: ForgewingReadToolName,
  input: unknown,
): Promise<unknown> {
  if (name === 'list_projects') {
    const start = offset(input);
    if (start === null) return { status: 'invalid_arguments' };
    const { data, error } = await scope.admin.from('projects')
      .select('id, name, validation_status').eq('organization_id', scope.organizationId)
      .order('id', { ascending: true }).range(start, start + 99);
    return error ? { status: 'read_failed' } : { status: 'ok', projects: data ?? [], offset: start,
      nextOffset: Array.isArray(data) && data.length === 100 ? start + 100 : null };
  }

  const projectId = argument(input, 'project_id');
  if (!projectId) return { status: 'invalid_arguments' };
  const project = await accessibleProject(scope, projectId);
  if (project.status !== 'ok') return { status: project.status };

  if (name === 'list_documents') {
    const start = offset(input);
    if (start === null) return { status: 'invalid_arguments' };
    const { data, error } = await scope.admin.from('documents')
      .select('id, title, name, document_type, document_role, processing_status, created_at, processed_at')
      .eq('organization_id', scope.organizationId).eq('project_id', projectId)
      .order('id', { ascending: true }).range(start, start + 99);
    return error ? { status: 'read_failed' } : { status: 'ok', projectId, documents: data ?? [],
      offset: start, nextOffset: Array.isArray(data) && data.length === 100 ? start + 100 : null };
  }

  if (name === 'read_project_truth') {
    const facts = await readScopedProjectFacts(scope.admin, scope.organizationId, projectId);
    if (facts.status !== 'read' && facts.status !== 'no_documents') return { status: facts.status, projectId };
    const corrections = await readScopedProjectCorrections(scope.admin, scope.organizationId, facts);
    if (corrections === null) return { status: 'read_failed', reason: 'corrections_unavailable', projectId };
    return { status: facts.status, projectId, documents: facts.documents.slice(0, 50).map((document) => ({
      documentId: document.documentId, coverage: document.coverage, inventory: document.inventory,
      publicationId: document.publicationId, generationId: document.generationId,
      sourceSha256: document.sourceSha256, duplicateOfDocumentId: document.duplicateOfDocumentId,
      facts: document.facts.slice(0, 50).map((fact) => ({ id: fact.id, fieldKey: fact.fieldKey,
        scope: fact.scope, valueText: fact.valueText, valueNumber: fact.valueNumber,
        valueDate: fact.valueDate, valueBoolean: fact.valueBoolean, source: fact.source,
        publicationId: fact.publicationId, generationId: fact.generationId })),
      withheld: document.withheld.slice(0, 50),
      truncated: document.facts.length > 50 || document.withheld.length > 50,
    })), corrections: corrections.slice(0, 100),
    truncated: facts.documents.length > 50 || corrections.length > 100 };
  }

  if (name === 'read_validation') {
    const runs = await scope.admin.from('project_validation_runs')
      .select('id, status, run_at, completed_at, findings_count, critical_count, warning_count, info_count')
      .eq('project_id', projectId).order('run_at', { ascending: false }).limit(1);
    if (runs.error) return { status: 'read_failed' };
    const latest = runs.data?.[0] ?? null;
    if (!latest) return { status: 'ok', projectId, latestRun: null, findings: [] };
    const findings = await scope.admin.from('project_validation_findings')
      .select('id, run_id, status, severity, category, rule_id, subject_type, subject_id, field, expected, actual, blocked_reason, created_at')
      .eq('project_id', projectId).eq('run_id', latest.id)
      .order('created_at', { ascending: false }).limit(100);
    if (findings.error) return { status: 'read_failed' };
    return { status: 'ok', projectId, latestRun: latest,
      findings: findings.data ?? [], findingsLimit: 100,
      findingsComplete: (findings.data?.length ?? 0) < 100 };
  }

  if (name === 'read_document_diagnostics') {
    const documentId = argument(input, 'document_id');
    if (!documentId) return { status: 'invalid_arguments' };
    const { data, error } = await scope.admin.from('documents').select('id')
      .eq('organization_id', scope.organizationId).eq('project_id', projectId)
      .eq('id', documentId).maybeSingle();
    if (error) return { status: 'read_failed' };
    if (!data) return { status: 'not_found' };
    const result = await readDocumentDiagnostics({ organizationId: scope.organizationId,
      sourceDocumentId: documentId }, { admin: scope.admin as never });
    return result.status === 'ok' ? { status: 'ok', documentId,
      diagnostics: result.diagnostics.slice(0, 50), truncated: result.diagnostics.length > 50 } : result;
  }

  if (name === 'read_document_field_evidence') {
    const documentId = argument(input, 'document_id');
    const fieldKey = argument(input, 'field_key');
    if (!documentId || !fieldKey) return { status: 'invalid_arguments' };
    return readDocumentInvestigationSource(scope.admin, {
      organizationId: scope.organizationId, projectId, documentId, fieldKey,
    });
  }

  if (name === 'read_resolution_cases') {
    const result = await readResolutionQueue({ organizationId: scope.organizationId, projectId },
      { admin: scope.admin as never, forgewingEnabled: false });
    if (result.status !== 'ok') return { status: result.status };
    return { status: 'ok', projectId, cases: result.queue.cases.slice(0, 50).map((entry) => ({
      caseId: entry.caseId, kind: entry.kind, tier: entry.tier, documentId: entry.documentId,
      physicalPageNumber: entry.physicalPageNumber, title: entry.title, problem: entry.problem,
      deterministicState: entry.deterministicState, sourceRefs: entry.sourceRefs,
      actionKinds: entry.actions.map((action) => action.kind),
    })), truncated: result.queue.cases.length > 50 };
  }

  if (name === 'read_project_audit') {
    const { data, error } = await scope.admin.from('activity_events')
      .select('id, project_id, entity_type, entity_id, event_type, old_value, new_value, changed_by, created_at')
      .eq('organization_id', scope.organizationId).eq('project_id', projectId)
      .order('created_at', { ascending: false }).limit(100);
    return error ? { status: 'read_failed' } : { status: 'ok', projectId,
      events: data ?? [], limit: 100, includesLegacyUnscopedEvents: false };
  }

  return { status: 'unsupported_tool' };
}
