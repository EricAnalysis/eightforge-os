import type { EvidenceObject } from '@/lib/extraction/types';
import { opaqueIds } from '@/lib/extraction/domain/opaqueIds';
import {
  physicalPageFromExtractorIteration,
  rehydratePhysicalPageCoordinate,
} from '@/lib/extraction/provenance/physicalPageCoordinate';
import type { PdfLayout, PdfToken } from '@/lib/extraction/pdf/extractText';
import { pricingAuthoritativePage, pricingAuthorityDiagnostics } from '@/lib/extraction/pdf/pricedScheduleAuthority';
import { isSupportedPricedScheduleVersion } from '@/lib/extraction/pdf/pricedScheduleVersion';
import {
  CANONICAL_FRAME_VERSION,
  type CanonicalBox,
  type CanonicalPageFrame,
  type GeometryCoordinateSpace,
} from '@/lib/extraction/geometry/canonicalPageFrame';
import {
  PDF_LAYOUT_OBSERVATION_VERSION,
  createPdfLayoutObservationIdentity,
  type PdfLayoutObservationIdentityContext,
} from '@/lib/extraction/pdf/layoutObservationIdentity';
import type {
  PagePricedScheduleReconstruction,
  PricedScheduleCellSourceRef,
} from '@/lib/extraction/pdf/pagePricedScheduleReconstruction';

export const PDF_LAYOUT_OBSERVATIONS_LAYER_VERSION = 'pdf_layout_observations_v1' as const;

export type PdfLayoutTokenObservation = EvidenceObject & Readonly<{
  kind: 'pdf_layout_token';
  evidence_object_id: string;
  source_artifact_id: string;
  physical_page_number: number;
  source_method: 'pdfjs' | 'ocr_fallback';
  raw_text: string;
}>;

export type PdfLayoutObservationClosureStatus =
  | 'complete'
  | 'incomplete'
  | 'legacy_unidentified'
  | 'not_applicable';

export type PdfLayoutObservationClosure = Readonly<{
  status: PdfLayoutObservationClosureStatus;
  accepted_ref_count: number;
  accepted_identified_ref_count: number;
  diagnostic_identified_ref_count: number;
  persisted_observation_count: number;
  unidentified_accepted_ref_count: number;
  missing_observation_ids: readonly string[];
  duplicate_observation_ids: readonly string[];
  mismatched_observation_ids: readonly string[];
}>;

export type PdfLayoutObservationsLayer = Readonly<{
  parser_version: typeof PDF_LAYOUT_OBSERVATIONS_LAYER_VERSION;
  observation_version: typeof PDF_LAYOUT_OBSERVATION_VERSION;
  source_kind: 'pdf';
  materialization_scope: 'priced_schedule_reconstruction_refs';
  source_document_id: string | null;
  source_artifact_id: string | null;
  total_physical_pages: number;
  observations: readonly PdfLayoutTokenObservation[];
  /** Exact original OCR render geometry, projected only for source verification. */
  source_page_geometries?: readonly Readonly<{
    physical_page_number: number;
    source_layer: 'ocr';
    page_representation_digest: string;
    pixel_width: number;
    pixel_height: number;
  }>[];
  /**
   * E2 canonical geometry sidecar.
   *
   * Derived, non-identity-bearing, and deliberately kept out of the
   * observations themselves: observation bounding boxes are compared exactly
   * against reconstruction refs, and candidate/proposal identity is a digest
   * over source geometry. Each entry restates the source box it was derived
   * from, so a consumer can only adopt canonical geometry for an observation
   * whose source box still matches.
   */
  canonical_geometry_v1?: PdfLayoutCanonicalGeometrySidecar;
  closure: PdfLayoutObservationClosure;
}>;

export type PdfLayoutCanonicalGeometrySidecar = Readonly<{
  frame_version: typeof CANONICAL_FRAME_VERSION;
  pages: readonly Readonly<{
    physical_page_number: number;
    page_representation_digest: string | null;
    frame: CanonicalPageFrame;
  }>[];
  observations: readonly Readonly<{
    observation_id: string;
    physical_page_number: number;
    source_coordinate_space: Exclude<GeometryCoordinateSpace, 'canonical_v1'>;
    source_bounding_box: Readonly<{ x_min: number; x_max: number; y_min: number; y_max: number }>;
    canonical_bounding_box: CanonicalBox;
  }>[];
}>;

export type PdfLayoutObservationBindingContext = Readonly<{
  sourceDocumentId: string;
  sourceArtifactId: string;
  totalPhysicalPages: number;
}>;

export type ResolvedPdfLayoutDiagnosticEvidence = Readonly<{
  reason: string;
  physicalPageNumber: number;
  rawText: string;
  sourceRefs: readonly PricedScheduleCellSourceRef[];
  observations: readonly PdfLayoutTokenObservation[];
}>;

type LocatedRef = Readonly<{
  page: number;
  ref: PricedScheduleCellSourceRef;
}>;

function acceptedRefs(reconstruction: PagePricedScheduleReconstruction): LocatedRef[] {
  return reconstruction.pages.flatMap((page) => (pricingAuthoritativePage(page, reconstruction.parser_version)?.rows ?? []).flatMap((row) =>
    row.cells.flatMap((cell) => cell.source_refs.map((ref) => ({
      page: page.physical_page_number,
      ref,
    })))));
}

function diagnosticRefs(reconstruction: PagePricedScheduleReconstruction): LocatedRef[] {
  return reconstruction.pages.flatMap((page) => [
    ...(page.header_interpretation?.status === 'unresolved' ? page.header_interpretation.source_refs : [])
      .map(ref => ({ page: page.physical_page_number, ref })),
    ...page.rejected_spines.flatMap((entry) => entry.source_refs.map((ref) => ({
      page: page.physical_page_number,
      ref,
    }))),
    ...page.unassigned_lines.flatMap((entry) => entry.source_refs.map((ref) => ({
      page: page.physical_page_number,
      ref,
    }))),
  ]);
}

/** Durable observations remain inspectable without becoming pricing anchors. */
function structuralRefs(reconstruction: PagePricedScheduleReconstruction): LocatedRef[] {
  return reconstruction.pages.flatMap((page) => [
    ...(page.table_edge_lines ?? []).flatMap((line) => line.source_refs.map((ref) => ({
      page: page.physical_page_number,
      ref,
    }))),
    ...(Array.isArray(page.ruling_line_resolutions) ? page.ruling_line_resolutions : []).flatMap((resolution) =>
      resolution?.source_ref ? [{ page: page.physical_page_number, ref: resolution.source_ref }] : []),
  ]);
}

/**
 * Evidence deterministic reconstruction could not resolve: role-less cells,
 * role-less tokens no row could take, rows of pages whose pricing authority was
 * withheld, and pages that produced no table at all. Materialized so a later
 * review can bind to exact observations. Never pricing anchors, and never part
 * of closure, which accounts only for accepted and diagnostic refs.
 */
function unresolvedEvidenceRefs(reconstruction: PagePricedScheduleReconstruction): LocatedRef[] {
  const located = (page: number) => (ref: PricedScheduleCellSourceRef): LocatedRef => ({ page, ref });
  return [
    ...reconstruction.pages.flatMap((page) => [
      ...page.rows.flatMap((row) => [...row.cells, ...(row.unresolved_role_cells ?? [])]
        .flatMap((cell) => cell.source_refs)),
      ...(page.unattached_role_less_tokens ?? []),
    ].map(located(page.physical_page_number))),
    ...(reconstruction.unresolved_pages ?? []).flatMap((page) =>
      [...page.header_lines, ...page.priced_lines]
        .flatMap((line) => line.source_refs)
        .map(located(page.physical_page_number))),
  ];
}

function tokenObservation(params: {
  token: PdfToken;
  page: number;
  context: PdfLayoutObservationIdentityContext;
  totalPhysicalPages: number;
}): PdfLayoutTokenObservation | null {
  const identity = params.token.observation_identity;
  if (!identity || params.token.observation_id !== identity.id || !params.token.source) return null;
  const expectedParser = params.token.source === 'pdfjs' ? 'pdfjs_text_content' : 'tesseract_blocks';
  if (identity.parser !== expectedParser) return null;
  const expectedIdentity = createPdfLayoutObservationIdentity({
    context: params.context,
    physicalPageNumber: params.page,
    sourceMethod: params.token.source,
    parser: expectedParser,
    parserObservationKey: identity.parser_observation_key,
    pageRepresentationDigest: identity.page_representation_digest,
  });
  if (expectedIdentity.id !== identity.id) return null;
  const ocrBox = params.token.source === 'ocr_fallback'
    ? params.token.ocr_source_geometry?.bbox : undefined;
  const boundingBox = {
    x_min: ocrBox?.x0 ?? params.token.x,
    x_max: ocrBox?.x1 ?? params.token.x + params.token.width,
    y_min: ocrBox?.y0 ?? params.token.y,
    y_max: ocrBox?.y1 ?? params.token.y + params.token.height,
  };
  const confidence = params.token.confidence == null
    ? (params.token.source === 'pdfjs' ? 0.95 : 0.5)
    : params.token.confidence;
  return Object.freeze({
    id: identity.id,
    evidence_object_id: identity.id,
    kind: 'pdf_layout_token',
    source_type: 'pdf',
    source_document_id: params.context.sourceDocumentId,
    source_artifact_id: params.context.sourceArtifactId,
    physical_page_coordinate: physicalPageFromExtractorIteration({
      sourceArtifact: {
        id: opaqueIds.existingSourceArtifact(params.context.sourceArtifactId),
        source_document_id: params.context.sourceDocumentId,
      },
      physicalPageNumber: params.page,
      totalPhysicalPages: params.totalPhysicalPages,
      sourceLayer: params.token.source === 'pdfjs' ? 'pdf_native_text' : 'ocr',
      artifactLocalIndex: params.page - 1,
    }),
    description: `PDF layout token on page ${params.page}`,
    text: params.token.text,
    raw_text: params.token.text,
    physical_page_number: params.page,
    source_method: params.token.source,
    location: { page: params.page, bounding_box: boundingBox },
    confidence,
    weak: confidence < 0.5,
    metadata: {
      source_document_id: params.context.sourceDocumentId,
      source_artifact_id: params.context.sourceArtifactId,
      source_extraction_path: PDF_LAYOUT_OBSERVATIONS_LAYER_VERSION,
      observation_version: identity.version,
      parser: identity.parser,
      parser_observation_key: identity.parser_observation_key,
      page_representation_digest: identity.page_representation_digest,
      source_method: params.token.source,
      bounding_box: boundingBox,
    },
  });
}

function observationIntegrityKey(observation: PdfLayoutTokenObservation): string {
  return JSON.stringify({
    id: observation.id,
    document: observation.source_document_id,
    artifact: observation.source_artifact_id,
    page: observation.physical_page_number,
    source: observation.source_method,
    text: observation.raw_text,
    bbox: observation.location.bounding_box,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function isPdfLayoutTokenObservation(value: unknown): value is PdfLayoutTokenObservation {
  if (
    !isRecord(value)
    || !isRecord(value.location)
    || !isRecord(value.location.bounding_box)
    || !isRecord(value.metadata)
  ) return false;
  const bbox = value.location.bounding_box;
  return typeof value.id === 'string'
    && value.evidence_object_id === value.id
    && value.kind === 'pdf_layout_token'
    && value.source_type === 'pdf'
    && typeof value.source_document_id === 'string'
    && typeof value.source_artifact_id === 'string'
    && Number.isSafeInteger(value.physical_page_number)
    && (value.source_method === 'pdfjs' || value.source_method === 'ocr_fallback')
    && typeof value.raw_text === 'string'
    && typeof value.location.page === 'number'
    && typeof bbox.x_min === 'number'
    && typeof bbox.x_max === 'number'
    && typeof bbox.y_min === 'number'
    && typeof bbox.y_max === 'number';
}

function persistedIdentityMatches(
  observation: PdfLayoutTokenObservation,
  context: PdfLayoutObservationIdentityContext,
  page: number,
): boolean {
  const metadata = observation.metadata;
  if (!metadata) return false;
  const expectedParser = observation.source_method === 'pdfjs'
    ? 'pdfjs_text_content'
    : 'tesseract_blocks';
  if (
    metadata.source_document_id !== context.sourceDocumentId
    || metadata.source_artifact_id !== context.sourceArtifactId
    || metadata.observation_version !== PDF_LAYOUT_OBSERVATION_VERSION
    || metadata.parser !== expectedParser
    || metadata.source_method !== observation.source_method
    || typeof metadata.parser_observation_key !== 'string'
    || typeof metadata.page_representation_digest !== 'string'
  ) return false;
  return createPdfLayoutObservationIdentity({
    context,
    physicalPageNumber: page,
    sourceMethod: observation.source_method,
    parser: expectedParser,
    parserObservationKey: metadata.parser_observation_key,
    pageRepresentationDigest: metadata.page_representation_digest,
  }).id === observation.id;
}

function refMatchesObservation(
  located: LocatedRef,
  observation: PdfLayoutTokenObservation,
  context: PdfLayoutObservationIdentityContext,
  totalPhysicalPages: number,
): boolean {
  const bbox = observation.location.bounding_box;
  const expectedLayer = observation.source_method === 'pdfjs' ? 'pdf_native_text' : 'ocr';
  const rehydrated = rehydratePhysicalPageCoordinate(observation.physical_page_coordinate, {
    sourceDocumentId: context.sourceDocumentId,
    sourceArtifactId: context.sourceArtifactId,
    page: located.page,
    requiresProvenance: true,
    expectedSourceLayer: expectedLayer,
    fallbackSourceLayer: expectedLayer,
    artifactLocalIndex: located.page - 1,
  });
  const coordinate = rehydrated.coordinate;
  return observation.id === located.ref.observation_id
    && persistedIdentityMatches(observation, context, located.page)
    && observation.physical_page_number === located.page
    && observation.location.page === located.page
    && rehydrated.status === 'rehydrated'
    && coordinate.mappingState === 'resolved_physical_page'
    && coordinate.sourceDocumentId === observation.source_document_id
    && coordinate.sourceArtifactId === observation.source_artifact_id
    && coordinate.physicalPageNumber === located.page
    && coordinate.artifactLocalIndex === located.page - 1
    && coordinate.totalPhysicalPages === totalPhysicalPages
    && observation.source_method === located.ref.source
    && observation.raw_text === located.ref.text
    && bbox?.x_min === located.ref.x_min
    && bbox.x_max === located.ref.x_max
    && bbox.y_min === located.ref.y_min
    && bbox.y_max === located.ref.y_max;
}

/** Exact source-ref closure for non-pricing interpretation evidence (e.g. headers).
 * This resolves persisted primitives only; it grants no row/pricing authority. */
export function resolvePdfLayoutSourceRefEvidence(params: {
  sourceRefs: readonly PricedScheduleCellSourceRef[];
  physicalPageNumber: number;
  persistedLayer: unknown;
  context: PdfLayoutObservationBindingContext;
}): readonly PdfLayoutTokenObservation[] | null {
  const layer = params.persistedLayer;
  if (!isRecord(layer) || layer.parser_version !== PDF_LAYOUT_OBSERVATIONS_LAYER_VERSION
    || layer.observation_version !== PDF_LAYOUT_OBSERVATION_VERSION || layer.source_kind !== 'pdf'
    || layer.materialization_scope !== 'priced_schedule_reconstruction_refs'
    || layer.source_document_id !== params.context.sourceDocumentId
    || layer.source_artifact_id !== params.context.sourceArtifactId
    || layer.total_physical_pages !== params.context.totalPhysicalPages
    || !Number.isSafeInteger(params.context.totalPhysicalPages) || params.context.totalPhysicalPages < 1
    || !Array.isArray(layer.observations) || params.sourceRefs.length === 0) return null;
  const resolved: PdfLayoutTokenObservation[] = [];
  const seen = new Set<string>();
  for (const ref of params.sourceRefs) {
    if (!ref.observation_id || seen.has(ref.observation_id)
      || ![ref.x_min, ref.x_max, ref.y_min, ref.y_max].every(Number.isFinite)
      || ref.x_min >= ref.x_max || ref.y_min >= ref.y_max) return null;
    const matches = layer.observations.filter((entry) => isRecord(entry) && entry.id === ref.observation_id);
    const observation = matches[0];
    if (matches.length !== 1 || !isPdfLayoutTokenObservation(observation)
      || observation.source_document_id !== params.context.sourceDocumentId
      || observation.source_artifact_id !== params.context.sourceArtifactId
      || !refMatchesObservation({ page: params.physicalPageNumber, ref }, observation, params.context,
        params.context.totalPhysicalPages)) return null;
    seen.add(ref.observation_id);
    resolved.push(observation);
  }
  return Object.freeze(resolved);
}

export function validatePdfLayoutObservationClosure(params: {
  reconstruction: PagePricedScheduleReconstruction;
  /** Persisted input is treated as untrusted JSON and closure is always recomputed. */
  observations: readonly unknown[];
  context: PdfLayoutObservationIdentityContext | null;
  totalPhysicalPages: number;
}): PdfLayoutObservationClosure {
  const accepted = acceptedRefs(params.reconstruction);
  const diagnostics = diagnosticRefs(params.reconstruction);
  if (accepted.length === 0 && diagnostics.length === 0) {
    return Object.freeze({
      status: 'not_applicable', accepted_ref_count: 0, accepted_identified_ref_count: 0,
      diagnostic_identified_ref_count: 0, persisted_observation_count: params.observations.length,
      unidentified_accepted_ref_count: 0,
      missing_observation_ids: [], duplicate_observation_ids: [], mismatched_observation_ids: [],
    });
  }
  const acceptedIdentified = accepted.filter((entry) => entry.ref.observation_id);
  const diagnosticIdentified = diagnostics.filter((entry) => entry.ref.observation_id);
  const unidentifiedAcceptedRefCount = accepted.length - acceptedIdentified.length;
  if (acceptedIdentified.length === 0) {
    return Object.freeze({
      status: 'legacy_unidentified',
      accepted_ref_count: accepted.length,
      accepted_identified_ref_count: acceptedIdentified.length,
      diagnostic_identified_ref_count: diagnosticIdentified.length,
      persisted_observation_count: params.observations.length,
      unidentified_accepted_ref_count: unidentifiedAcceptedRefCount,
      missing_observation_ids: [], duplicate_observation_ids: [], mismatched_observation_ids: [],
    });
  }
  if (!params.context || unidentifiedAcceptedRefCount > 0) {
    return Object.freeze({
      status: 'incomplete',
      accepted_ref_count: accepted.length,
      accepted_identified_ref_count: acceptedIdentified.length,
      diagnostic_identified_ref_count: diagnosticIdentified.length,
      persisted_observation_count: params.observations.length,
      unidentified_accepted_ref_count: unidentifiedAcceptedRefCount,
      missing_observation_ids: [],
      duplicate_observation_ids: [],
      mismatched_observation_ids: params.context
        ? []
        : [...new Set(acceptedIdentified.map((entry) => entry.ref.observation_id!))].sort(),
    });
  }
  const byId = new Map<string, unknown[]>();
  for (const observation of params.observations) {
    const id = isRecord(observation) && typeof observation.id === 'string' ? observation.id : null;
    if (!id) continue;
    byId.set(id, [...(byId.get(id) ?? []), observation]);
  }
  const duplicateIds = [...byId.entries()]
    .filter(([, definitions]) => definitions.length !== 1)
    .map(([id]) => id)
    .sort();
  const missingIds = [...new Set(acceptedIdentified
    .map((entry) => entry.ref.observation_id!)
    .filter((id) => !byId.has(id)))]
    .sort();
  const mismatchedIds = [...new Set(acceptedIdentified.flatMap((entry) => {
    const definitions = byId.get(entry.ref.observation_id!) ?? [];
    const observation = definitions[0];
    return definitions.length === 1
      && isPdfLayoutTokenObservation(observation)
      && observation.source_document_id === params.context!.sourceDocumentId
      && observation.source_artifact_id === params.context!.sourceArtifactId
      && refMatchesObservation(entry, observation, params.context!, params.totalPhysicalPages)
      ? []
      : [entry.ref.observation_id!];
  }))].sort();
  return Object.freeze({
    status: duplicateIds.length === 0 && missingIds.length === 0 && mismatchedIds.length === 0
      ? 'complete'
      : 'incomplete',
    accepted_ref_count: accepted.length,
    accepted_identified_ref_count: acceptedIdentified.length,
    diagnostic_identified_ref_count: diagnosticIdentified.length,
    persisted_observation_count: params.observations.length,
    unidentified_accepted_ref_count: unidentifiedAcceptedRefCount,
    missing_observation_ids: missingIds,
    duplicate_observation_ids: duplicateIds,
    mismatched_observation_ids: mismatchedIds,
  });
}

/**
 * Resolves accepted reconstruction refs to their exact persisted EvidenceObjects.
 * The persisted layer is untrusted: its envelope and closure are independently
 * validated against caller-owned source context before any object is returned.
 */
export function resolvePdfLayoutObservationEvidence(params: {
  reconstruction: PagePricedScheduleReconstruction;
  persistedLayer: unknown;
  context: PdfLayoutObservationBindingContext | null;
}): readonly PdfLayoutTokenObservation[] | null {
  if (!isSupportedPricedScheduleVersion(params.reconstruction.parser_version)
    || pricingAuthorityDiagnostics(params.reconstruction).length) return null;
  if (params.reconstruction.pages.some((page) =>
    page.rows.some((row) => row.physical_page_number !== page.physical_page_number))) {
    return null;
  }
  if (!params.context || !isRecord(params.persistedLayer)) return null;
  const layer = params.persistedLayer;
  if (
    layer.parser_version !== PDF_LAYOUT_OBSERVATIONS_LAYER_VERSION
    || layer.observation_version !== PDF_LAYOUT_OBSERVATION_VERSION
    || layer.source_kind !== 'pdf'
    || layer.materialization_scope !== 'priced_schedule_reconstruction_refs'
    || layer.source_document_id !== params.context.sourceDocumentId
    || layer.source_artifact_id !== params.context.sourceArtifactId
    || layer.total_physical_pages !== params.context.totalPhysicalPages
    || !Array.isArray(layer.observations)
  ) return null;

  const identityContext: PdfLayoutObservationIdentityContext = {
    sourceDocumentId: params.context.sourceDocumentId,
    sourceArtifactId: params.context.sourceArtifactId,
  };
  const closure = validatePdfLayoutObservationClosure({
    reconstruction: params.reconstruction,
    observations: layer.observations,
    context: identityContext,
    totalPhysicalPages: params.context.totalPhysicalPages,
  });
  if (closure.status !== 'complete') return null;

  const acceptedIds = [...new Set(acceptedRefs(params.reconstruction)
    .flatMap((entry) => entry.ref.observation_id
      ? [String(entry.ref.observation_id)]
      : []))]
    .sort((left, right) => left.localeCompare(right, 'en-US'));
  const byId = new Map<string, PdfLayoutTokenObservation>();
  for (const observation of layer.observations) {
    if (isPdfLayoutTokenObservation(observation) && acceptedIds.includes(observation.id)) {
      byId.set(observation.id, observation);
    }
  }
  if (byId.size !== acceptedIds.length) return null;
  return Object.freeze(acceptedIds.map((id) => byId.get(id)!));
}

/**
 * Resolves each reconstructed row atomically and unions only complete rows.
 * A malformed neighboring row must not suppress evidence for an independently
 * complete row, while no row can ever publish a partial anchor set.
 */
export function resolvePdfLayoutObservationEvidenceByRow(params: {
  reconstruction: PagePricedScheduleReconstruction;
  persistedLayer: unknown;
  context: PdfLayoutObservationBindingContext | null;
}): readonly PdfLayoutTokenObservation[] {
  const byId = new Map<string, PdfLayoutTokenObservation>();
  for (const structuralPage of params.reconstruction.pages) {
    const page = pricingAuthoritativePage(structuralPage, params.reconstruction.parser_version);
    if (!page) continue;
    for (const row of page.rows) {
      const resolved = resolvePdfLayoutObservationEvidence({
        reconstruction: {
          parser_version: params.reconstruction.parser_version,
          pages: [{ ...page, rows: [row], rejected_spines: [], unassigned_lines: [] }],
        },
        persistedLayer: params.persistedLayer,
        context: params.context,
      });
      for (const observation of resolved ?? []) byId.set(observation.id, observation);
    }
  }
  return Object.freeze([...byId.values()].sort((left, right) =>
    left.id.localeCompare(right.id, 'en-US')));
}

/**
 * Resolves rejected reconstruction diagnostics without making them accepted
 * pricing rows. Every referenced primitive must close exactly against the
 * persisted layout-observation layer; one malformed diagnostic fails the
 * requested diagnostic set closed.
 */
export function resolvePdfLayoutDiagnosticEvidence(params: {
  reconstruction: PagePricedScheduleReconstruction;
  persistedLayer: unknown;
  context: PdfLayoutObservationBindingContext | null;
  reason: string;
}): readonly ResolvedPdfLayoutDiagnosticEvidence[] {
  if (!params.context || !isRecord(params.persistedLayer)) return [];
  const layer = params.persistedLayer;
  if (
    !isSupportedPricedScheduleVersion(params.reconstruction.parser_version)
    || layer.parser_version !== PDF_LAYOUT_OBSERVATIONS_LAYER_VERSION
    || layer.observation_version !== PDF_LAYOUT_OBSERVATION_VERSION
    || layer.source_kind !== 'pdf'
    || layer.materialization_scope !== 'priced_schedule_reconstruction_refs'
    || layer.source_document_id !== params.context.sourceDocumentId
    || layer.source_artifact_id !== params.context.sourceArtifactId
    || layer.total_physical_pages !== params.context.totalPhysicalPages
    || !Array.isArray(layer.observations)
  ) return [];

  const identityContext: PdfLayoutObservationIdentityContext = {
    sourceDocumentId: params.context.sourceDocumentId,
    sourceArtifactId: params.context.sourceArtifactId,
  };
  const definitions = new Map<string, unknown[]>();
  for (const observation of layer.observations) {
    const id = isRecord(observation) && typeof observation.id === 'string'
      ? observation.id
      : null;
    if (id) definitions.set(id, [...(definitions.get(id) ?? []), observation]);
  }

  const diagnostics = params.reconstruction.pages.flatMap((page) =>
    page.rejected_spines
      .filter((entry) => entry.reason === params.reason)
      .map((entry) => ({ page: page.physical_page_number, entry })));
  const claimedIds = new Set<string>();
  const resolved: ResolvedPdfLayoutDiagnosticEvidence[] = [];
  for (const { page, entry } of diagnostics) {
    if (entry.physical_page_number !== page || entry.source_refs.length === 0) return [];
    const ids = entry.source_refs.map((ref) => ref.observation_id);
    if (ids.some((id) => !id) || new Set(ids).size !== ids.length) return [];
    const observations: PdfLayoutTokenObservation[] = [];
    for (const ref of entry.source_refs) {
      const id = ref.observation_id!;
      if (claimedIds.has(id)) return [];
      const candidates = definitions.get(id) ?? [];
      const observation = candidates[0];
      if (
        candidates.length !== 1
        || !isPdfLayoutTokenObservation(observation)
        || observation.source_document_id !== params.context.sourceDocumentId
        || observation.source_artifact_id !== params.context.sourceArtifactId
        || !refMatchesObservation(
          { page, ref },
          observation,
          identityContext,
          params.context.totalPhysicalPages,
        )
      ) return [];
      claimedIds.add(id);
      observations.push(observation);
    }
    observations.sort((left, right) => left.id.localeCompare(right.id, 'en-US'));
    resolved.push(Object.freeze({
      reason: entry.reason,
      physicalPageNumber: page,
      rawText: entry.raw_text,
      sourceRefs: Object.freeze([...entry.source_refs]),
      observations: Object.freeze(observations),
    }));
  }
  resolved.sort((left, right) => {
    const pageOrder = left.physicalPageNumber - right.physicalPageNumber;
    return pageOrder || left.observations.map((entry) => entry.id).join(':')
      .localeCompare(right.observations.map((entry) => entry.id).join(':'), 'en-US');
  });
  return Object.freeze(resolved);
}

function sourceGeometryOf(token: PdfToken): Readonly<{
  space: Exclude<GeometryCoordinateSpace, 'canonical_v1'>;
  box: Readonly<{ x_min: number; x_max: number; y_min: number; y_max: number }>;
}> {
  const ocrBox = token.source === 'ocr_fallback' ? token.ocr_source_geometry?.bbox : undefined;
  return ocrBox
    ? { space: 'ocr_render_px', box: { x_min: ocrBox.x0, x_max: ocrBox.x1, y_min: ocrBox.y0, y_max: ocrBox.y1 } }
    : {
        space: 'pdf_user_unrotated',
        box: {
          x_min: token.x, x_max: token.x + token.width,
          y_min: token.y, y_max: token.y + token.height,
        },
      };
}

/** Canonical geometry for exactly the observations this layer materializes. */
function buildCanonicalGeometrySidecar(
  layout: PdfLayout,
  durableObservationIds: ReadonlySet<string>,
): PdfLayoutCanonicalGeometrySidecar | null {
  // One observation id must describe one token. A repeated id is exactly the
  // condition the closure reports as `duplicate_observation_ids`, so its
  // geometry is ambiguous and is dropped rather than resolved by first-wins.
  const candidates = new Map<string, Readonly<{
    observation_id: string;
    physical_page_number: number;
    source_coordinate_space: Exclude<GeometryCoordinateSpace, 'canonical_v1'>;
    source_bounding_box: Readonly<{ x_min: number; x_max: number; y_min: number; y_max: number }>;
    canonical_bounding_box: CanonicalBox;
  }> | null>();
  for (const page of layout.pages) {
    for (const line of page.lines) {
      for (const token of line.tokens) {
        const id = token.observation_id;
        if (!id || !durableObservationIds.has(id)) continue;
        if (candidates.has(id)) {
          candidates.set(id, null);
          continue;
        }
        if (!token.canonical_bbox) continue;
        const source = sourceGeometryOf(token);
        candidates.set(id, Object.freeze({
          observation_id: String(id),
          physical_page_number: page.page_number,
          source_coordinate_space: source.space,
          source_bounding_box: Object.freeze(source.box),
          canonical_bounding_box: token.canonical_bbox,
        }));
      }
    }
  }
  const observations = [...candidates.values()].flatMap((entry) => entry ? [entry] : []);
  // Frames are carried only for pages this sidecar actually describes; a frame
  // for a page with no canonical observation would be persisted weight that
  // nothing reads (the viewer derives its frame from the rendered page).
  const describedPages = new Set(observations.map((entry) => entry.physical_page_number));
  const pages = layout.pages.flatMap((page) => page.canonical_frame && describedPages.has(page.page_number)
    ? [Object.freeze({
        physical_page_number: page.page_number,
        page_representation_digest: page.effective_representation_digest ?? null,
        frame: page.canonical_frame,
      })]
    : []);
  if (pages.length === 0 && observations.length === 0) return null;
  return Object.freeze({
    frame_version: CANONICAL_FRAME_VERSION,
    pages: Object.freeze(pages.sort((left, right) => left.physical_page_number - right.physical_page_number)),
    observations: Object.freeze(observations.sort((left, right) =>
      left.observation_id.localeCompare(right.observation_id, 'en-US'))),
  });
}

/**
 * Canonical boxes for observations whose *source* box still matches, keyed by
 * observation id.
 *
 * Adoption is conditional on purpose: the sidecar is derived, so a consumer may
 * only draw canonical geometry for evidence whose historical box is unchanged.
 * Anything else falls back to converting the historical box itself.
 */
export function resolveCanonicalObservationBoxes(
  sidecar: unknown,
  expected: readonly Readonly<{
    observationId: string;
    physicalPageNumber: number;
    boundingBox: Readonly<{ xMin: number; xMax: number; yMin: number; yMax: number }>;
  }>[],
): ReadonlyMap<string, CanonicalBox> {
  const resolved = new Map<string, CanonicalBox>();
  if (!isRecord(sidecar) || sidecar.frame_version !== CANONICAL_FRAME_VERSION
    || !Array.isArray(sidecar.observations)) return resolved;
  // The persisted sidecar is untrusted. An id defined more than once is
  // ambiguous and stays unusable however many times it repeats, so it is
  // poisoned rather than deleted (a third copy must not resurrect it).
  const byId = new Map<string, Record<string, unknown> | null>();
  for (const entry of sidecar.observations) {
    if (!isRecord(entry) || typeof entry.observation_id !== 'string') continue;
    byId.set(entry.observation_id, byId.has(entry.observation_id) ? null : entry);
  }
  for (const target of expected) {
    const entry = byId.get(target.observationId);
    const source = isRecord(entry?.source_bounding_box) ? entry.source_bounding_box : null;
    const canonical = entry?.canonical_bounding_box;
    if (!entry || !source || entry.physical_page_number !== target.physicalPageNumber
      || source.x_min !== target.boundingBox.xMin || source.x_max !== target.boundingBox.xMax
      || source.y_min !== target.boundingBox.yMin || source.y_max !== target.boundingBox.yMax
      || !isCanonicalGeometryBox(canonical)) continue;
    resolved.set(target.observationId, canonical);
  }
  return resolved;
}

function isCanonicalGeometryBox(value: unknown): value is CanonicalBox {
  return isRecord(value) && value.coordinate_space === 'canonical_v1'
    && ['x_min', 'x_max', 'y_min', 'y_max'].every((key) =>
      typeof value[key] === 'number' && Number.isFinite(value[key]));
}

export function buildPdfLayoutObservationsLayer(params: {
  layout: PdfLayout;
  reconstruction: PagePricedScheduleReconstruction;
  context: PdfLayoutObservationIdentityContext | null;
}): PdfLayoutObservationsLayer {
  const durableIds = new Set([
    ...acceptedRefs(params.reconstruction),
    ...diagnosticRefs(params.reconstruction),
    ...structuralRefs(params.reconstruction),
    ...unresolvedEvidenceRefs(params.reconstruction),
  ].flatMap((entry) => entry.ref.observation_id ? [entry.ref.observation_id] : []));
  const definitions = new Map<string, PdfLayoutTokenObservation[]>();
  if (params.context) {
    for (const page of params.layout.pages) {
      for (const line of page.lines) {
        for (const token of line.tokens) {
          if (!token.observation_id || !durableIds.has(token.observation_id)) continue;
          const observation = tokenObservation({
            token,
            page: page.page_number,
            context: params.context,
            totalPhysicalPages: params.layout.page_count,
          });
          if (!observation) continue;
          definitions.set(observation.id, [...(definitions.get(observation.id) ?? []), observation]);
        }
      }
    }
  }
  const observations = [...definitions.values()].flat().sort((left, right) => {
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    const leftIntegrity = observationIntegrityKey(left);
    const rightIntegrity = observationIntegrityKey(right);
    return leftIntegrity === rightIntegrity ? 0 : leftIntegrity < rightIntegrity ? -1 : 1;
  });
  const sourcePageGeometries = params.layout.pages.flatMap((page) => {
    const ocrTokens = page.lines.flatMap((line) => line.tokens)
      .filter((token) => token.source === 'ocr_fallback' && token.ocr_source_geometry);
    if (ocrTokens.length === 0 || !page.effective_representation_digest) return [];
    const dimensions = new Set(ocrTokens.map((token) =>
      `${token.ocr_source_geometry!.pixel_width}:${token.ocr_source_geometry!.pixel_height}`));
    if (dimensions.size !== 1) return [];
    const geometry = ocrTokens[0]!.ocr_source_geometry!;
    return [Object.freeze({
      physical_page_number: page.page_number,
      source_layer: 'ocr' as const,
      page_representation_digest: page.effective_representation_digest,
      pixel_width: geometry.pixel_width,
      pixel_height: geometry.pixel_height,
    })];
  }).sort((left, right) => left.physical_page_number - right.physical_page_number);
  const canonicalGeometry = buildCanonicalGeometrySidecar(params.layout, new Set(observations.map((entry) => entry.id)));
  const closure = validatePdfLayoutObservationClosure({
    reconstruction: params.reconstruction,
    observations,
    context: params.context,
    totalPhysicalPages: params.layout.page_count,
  });
  return Object.freeze({
    parser_version: PDF_LAYOUT_OBSERVATIONS_LAYER_VERSION,
    observation_version: PDF_LAYOUT_OBSERVATION_VERSION,
    source_kind: 'pdf',
    materialization_scope: 'priced_schedule_reconstruction_refs',
    source_document_id: params.context?.sourceDocumentId ?? null,
    source_artifact_id: params.context?.sourceArtifactId ?? null,
    total_physical_pages: params.layout.page_count,
    observations: Object.freeze(observations),
    ...(sourcePageGeometries.length > 0
      ? { source_page_geometries: Object.freeze(sourcePageGeometries) }
      : {}),
    ...(canonicalGeometry ? { canonical_geometry_v1: canonicalGeometry } : {}),
    closure,
  });
}

/**
 * Gate 3 native-table provenance sidecar. The table extractor records, per
 * cell, the observation ids of the tokens it was built from
 * (PdfTableCell.source_observation_ids); this layer materializes exactly those
 * tokens, with the same identity and shape as layout_observations_v1, for the
 * cells of money-bearing table rows (the only rows a table rate can come
 * from). It is a separate layer so the priced-schedule layer, its closure and
 * its materialization scope are unchanged. Never a pricing anchor by itself:
 * the database verifies table-row facts against it.
 */
export const PDF_TABLE_OBSERVATIONS_LAYER_VERSION = 'pdf_table_observations_v1' as const;

export type PdfTableObservationsLayer = Readonly<{
  parser_version: typeof PDF_TABLE_OBSERVATIONS_LAYER_VERSION;
  observation_version: typeof PDF_LAYOUT_OBSERVATION_VERSION;
  source_kind: 'pdf';
  // Money rows' cells, plus, for a table with a column model, its header
  // cells and every row's cells (the semantic-role proof's inventory).
  materialization_scope: 'pdf_table_money_row_cells' | 'pdf_table_cells_and_headers';
  source_document_id: string;
  source_artifact_id: string;
  total_physical_pages: number;
  observations: readonly PdfLayoutTokenObservation[];
}>;

const TABLE_MONEY_TEXT = /\$\s?\d|\b\d[\d,]*\.\d{2}\b/;

export function buildPdfTableObservationsLayer(params: {
  layout: PdfLayout;
  tables: ReadonlyArray<{
    rows: ReadonlyArray<{ cells: ReadonlyArray<{ text: string; source_observation_ids?: readonly string[] }> }>;
    column_model?: { columns: ReadonlyArray<{ source_observation_ids: readonly string[] }> };
  }>;
  context: PdfLayoutObservationIdentityContext | null;
}): PdfTableObservationsLayer | null {
  if (!params.context) return null;
  const wanted = new Set(params.tables.flatMap((table) => [
    ...table.rows
      .filter((row) => table.column_model || row.cells.some((cell) => TABLE_MONEY_TEXT.test(cell.text)))
      .flatMap((row) => row.cells.flatMap((cell) => cell.source_observation_ids ?? [])),
    ...(table.column_model?.columns.flatMap((column) => column.source_observation_ids) ?? []),
  ]));
  const semantic = params.tables.some((table) => table.column_model);
  if (wanted.size === 0) return null;
  const observations: PdfLayoutTokenObservation[] = [];
  for (const page of params.layout.pages) {
    for (const line of page.lines) {
      for (const token of line.tokens) {
        if (!token.observation_id || !wanted.has(token.observation_id)) continue;
        const observation = tokenObservation({
          token, page: page.page_number, context: params.context, totalPhysicalPages: params.layout.page_count,
        });
        if (observation) observations.push(observation);
      }
    }
  }
  if (observations.length === 0) return null;
  // Duplicate definitions are kept, not resolved: verification requires an id
  // to resolve to exactly one observation.
  observations.sort((left, right) => (left.id === right.id
    ? (observationIntegrityKey(left) < observationIntegrityKey(right) ? -1 : 1)
    : (left.id < right.id ? -1 : 1)));
  return Object.freeze({
    parser_version: PDF_TABLE_OBSERVATIONS_LAYER_VERSION,
    observation_version: PDF_LAYOUT_OBSERVATION_VERSION,
    source_kind: 'pdf',
    materialization_scope: semantic ? 'pdf_table_cells_and_headers' : 'pdf_table_money_row_cells',
    source_document_id: params.context.sourceDocumentId,
    source_artifact_id: params.context.sourceArtifactId,
    total_physical_pages: params.layout.page_count,
    observations: Object.freeze(observations),
  });
}
