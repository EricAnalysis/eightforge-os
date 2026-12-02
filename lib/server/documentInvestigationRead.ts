import type { SupabaseClient } from '@supabase/supabase-js';

import { pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import { loadCurrentSourceIdentityByDocumentId } from '@/lib/server/currentSourceIdentity';
import { readProjectReviewedTruth } from '@/lib/server/reviewedTruthRead';
import { correctionSourceBinding } from '@/lib/documentFactOverrides';
import { canonicalEffectiveFactKey, effectiveFactKeyAliases } from '@/lib/effectiveFacts';
import { isSupportedInvestigationFieldKey } from '@/lib/documentInvestigation';
import { rehydratePhysicalPageCoordinate } from '@/lib/extraction/provenance/physicalPageCoordinate';
import { readPublishedMachineFactValue } from '@/lib/server/publishedMachineFactValue';

export type InvestigationPage = Readonly<{ pageNumber: number; text: string; sourceMethod: string }>;
export type InvestigationSource = Readonly<{
  projectId: string;
  documentId: string;
  fieldKey: string;
  sourceSha256: string;
  sourceArtifactId: string;
  extractionId: string;
  machineValue: string | number | boolean | null;
  machineEvidenceVerdict: 'verified' | 'unsupported' | 'pending' | null;
  machineWithholdingReason: string | null;
  effectiveCorrection: string | number | boolean | null;
  heldCorrectionReasons: readonly string[];
  diagnostics: readonly string[];
  pages: readonly InvestigationPage[];
  coverage: Readonly<{ suppliedPages: readonly number[]; totalPages: number | null; limited: boolean }>;
}>;

export type InvestigationSourceRead =
  | Readonly<{ status: 'ok'; source: InvestigationSource }>
  | Readonly<{ status: 'not_found' | 'unsupported_field' | 'unavailable'; reason: string }>;

const MAX_PAGES = 20;
const MAX_PAGE_CHARS = 1600;
const MAX_EXTRACTION_ROWS = 50;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function scalar(value: unknown): string | number | boolean | null {
  return typeof value === 'string' || typeof value === 'boolean'
    || typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Read only one selected document; an incomplete or historical extraction never becomes current evidence. */
export async function readDocumentInvestigationSource(
  admin: SupabaseClient,
  params: Readonly<{ organizationId: string; projectId: string; documentId: string; fieldKey: string }>,
): Promise<InvestigationSourceRead> {
  if (!isSupportedInvestigationFieldKey(params.fieldKey)) {
    return { status: 'unsupported_field', reason: 'This field is not supported for source investigation.' };
  }
  const { data: project, error: projectError } = await admin.from('projects')
    .select('id, organization_id').eq('id', params.projectId).eq('organization_id', params.organizationId).maybeSingle();
  if (projectError) return { status: 'unavailable', reason: 'Project access could not be verified.' };
  if (!project) return { status: 'not_found', reason: 'Project not found.' };

  const { data: document, error: documentError } = await admin.from('documents')
    .select('id, project_id, organization_id').eq('id', params.documentId)
    .eq('organization_id', params.organizationId).eq('project_id', params.projectId).maybeSingle();
  if (documentError) return { status: 'unavailable', reason: 'Document access could not be verified.' };
  if (!document) return { status: 'not_found', reason: 'Document not found in this project.' };

  const identities = await loadCurrentSourceIdentityByDocumentId(admin, params.organizationId, [params.documentId]);
  const current = identities?.get(params.documentId);
  if (!current?.sha256 || !current.artifactId) {
    return { status: 'unavailable', reason: 'The current document source identity is unavailable.' };
  }
  const sourceArtifactId = current.artifactId;

  const { data: extractionRows, error: extractionError } = await admin.from('document_extractions')
    .select('id, document_id, created_at, data').eq('organization_id', params.organizationId)
    .eq('document_id', params.documentId).is('field_key', null)
    .order('created_at', { ascending: false }).limit(MAX_EXTRACTION_ROWS);
  if (extractionError || !Array.isArray(extractionRows) || extractionRows.length >= MAX_EXTRACTION_ROWS) {
    return { status: 'unavailable', reason: 'The current extraction could not be read completely.' };
  }
  const row = pickPreferredExtractionBlob(extractionRows);
  const payload = record(row?.data);
  const extraction = record(payload?.extraction);
  const provenance = record(extraction?.physical_page_provenance_v1);
  if (!row || !payload || !extraction || provenance?.capture_state !== 'captured'
    || provenance.source_artifact_id !== sourceArtifactId) {
    return { status: 'unavailable', reason: 'No complete extraction is bound to the current source.' };
  }
  const evidence = record(extraction.evidence_v1);
  const diagnostics = (Array.isArray(evidence?.claim_withholdings) ? evidence.claim_withholdings : [])
    .map(record).filter((entry): entry is Record<string, unknown> => entry !== null)
    .filter((entry) => Array.isArray(entry.source_path)
      && entry.source_path.some((part) => typeof part === 'string' && part === params.fieldKey))
    .slice(0, 10).map((entry) => typeof entry.reason === 'string' ? entry.reason : 'claim_withheld');
  const rawPages = Array.isArray(evidence?.page_text) ? evidence.page_text : [];
  const totalPages = typeof provenance.total_physical_pages === 'number'
    && Number.isSafeInteger(provenance.total_physical_pages) && provenance.total_physical_pages > 0
    ? provenance.total_physical_pages : null;
  const provenancePages = Array.isArray(provenance.pages) ? provenance.pages : [];
  const provenPages = new Set(provenancePages.map(record)
    .filter((page): page is Record<string, unknown> => page !== null)
    .flatMap((page) => {
      const number = page.physicalPageNumber;
      if (!Number.isSafeInteger(number)) return [];
      const proof = rehydratePhysicalPageCoordinate(page, {
        sourceDocumentId: params.documentId, sourceArtifactId,
        page: Number(number), requiresProvenance: true, fallbackSourceLayer: 'pdf_native_text',
      });
      return proof.status === 'rehydrated' && proof.coordinate.mappingState === 'resolved_physical_page'
        && proof.coordinate.totalPhysicalPages === totalPages
        ? [`${number}:${proof.coordinate.sourceLayer}:${proof.coordinate.artifactLocalIndex}`] : [];
    }));
  const usablePages = rawPages.map(record).filter((page): page is Record<string, unknown> => page !== null)
    .filter((page) => Number.isSafeInteger(page.page_number) && Number(page.page_number) > 0
      && (totalPages === null || Number(page.page_number) <= totalPages)
      && typeof page.text === 'string' && page.text.trim().length > 0
      && page.physical_page_mapping_origin !== 'synthetic_unlocated'
      && (() => {
        const proof = rehydratePhysicalPageCoordinate(page.physical_page_coordinate, {
          sourceDocumentId: params.documentId, sourceArtifactId,
          page: Number(page.page_number), requiresProvenance: true,
          expectedSourceLayer: page.source_method === 'ocr' ? 'ocr' : 'pdf_native_text',
          fallbackSourceLayer: page.source_method === 'ocr' ? 'ocr' : 'pdf_native_text',
        });
        return proof.status === 'rehydrated' && proof.coordinate.mappingState === 'resolved_physical_page'
          && proof.coordinate.totalPhysicalPages === totalPages
          && provenPages.has(`${page.page_number}:${proof.coordinate.sourceLayer}:${proof.coordinate.artifactLocalIndex}`);
      })());
  const pages = usablePages.slice(0, MAX_PAGES).map((page) => ({
    pageNumber: Number(page.page_number), text: String(page.text).slice(0, MAX_PAGE_CHARS),
    sourceMethod: typeof page.source_method === 'string' ? page.source_method : 'unknown',
  }));
  if (pages.length === 0) return { status: 'unavailable', reason: 'No page text with verified physical page locations is available.' };
  const reviewed = await readProjectReviewedTruth(admin as never, {
    organizationId: params.organizationId, documentIds: [params.documentId],
  }).catch(() => null);
  if (!reviewed || reviewed.status !== 'ok') {
    return { status: 'unavailable', reason: 'Current operator corrections could not be verified.' };
  }
  const matching = (key: string) => canonicalEffectiveFactKey(key) === canonicalEffectiveFactKey(params.fieldKey);
  let effectiveCorrection = scalar(reviewed.effective.find((entry) => matching(entry.factKey))?.value);
  const heldCorrectionReasons: string[] = reviewed.held.filter((entry) => matching(entry.factKey)).map((entry) => entry.reason);
  const { data: overrides, error: overridesError } = await admin.from('document_fact_overrides')
    .select('field_key, value_json, reviewed_source_sha256, created_at')
    .eq('organization_id', params.organizationId).eq('document_id', params.documentId)
    .in('field_key', effectiveFactKeyAliases(params.fieldKey)).eq('is_active', true)
    .order('created_at', { ascending: false }).limit(2);
  if (overridesError || !Array.isArray(overrides) || overrides.length > 1) {
    return { status: 'unavailable', reason: 'The current correction could not be verified.' };
  }
  const active = record(overrides[0]);
  if (active) {
    const binding = correctionSourceBinding(typeof active.reviewed_source_sha256 === 'string'
      ? active.reviewed_source_sha256 : null, current.sha256);
    if (binding === 'current') effectiveCorrection = scalar(active.value_json);
    else heldCorrectionReasons.push(binding);
  }
  const published = await readPublishedMachineFactValue(admin, {
    documentId: params.documentId, fieldKeys: effectiveFactKeyAliases(params.fieldKey),
  });
  // A failed or ambiguous A2 read must not fall back to a historical fact row.
  const machineValue = scalar(published?.value);
  const limited = usablePages.length > MAX_PAGES || usablePages.some((page) => String(page.text).length > MAX_PAGE_CHARS)
    || (totalPages !== null && usablePages.length < totalPages);
  return { status: 'ok', source: {
    projectId: params.projectId, documentId: params.documentId, fieldKey: params.fieldKey,
    sourceSha256: current.sha256, sourceArtifactId,
    extractionId: row.id, machineValue,
    machineEvidenceVerdict: published?.evidence_verdict ?? null,
    machineWithholdingReason: published?.withholding_reason ?? null,
    effectiveCorrection, heldCorrectionReasons, diagnostics, pages,
    coverage: { suppliedPages: pages.map((page) => page.pageNumber), totalPages, limited },
  } };
}
