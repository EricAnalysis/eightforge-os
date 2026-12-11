import { classifyContractualAuthority } from '@/lib/contracts/instrumentAuthority';
import { withSourceDocument } from '@/lib/extraction/withSourceDocument';
import { buildEvidenceMap } from '@/lib/extraction/pdf/buildEvidenceMap';
import type { PdfFormField } from '@/lib/extraction/pdf/extractForms';
import type { PdfTable } from '@/lib/extraction/pdf/extractTables';
import type { EvidenceObject, ExtractionGap } from '@/lib/extraction/types';
import type {
  ExtractNodeInput,
  ExtractNodeOutput,
  ExtractedNodeDocument,
} from '@/lib/pipeline/types';
import type { DocumentFamily } from '@/lib/types/documentIntelligence';
import {
  inheritPhysicalPageCoordinates,
  rehydratePhysicalPageCoordinate,
  type PageSourceLayer,
  type PhysicalPageCoordinate,
} from '@/lib/extraction/provenance/physicalPageCoordinate';
import {
  pageScopeApplies,
  resolveProvenanceCaptureState,
} from '@/lib/extraction/provenance/provenanceCaptureState';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function detectedDocumentTypeFromExtraction(extractionData: Record<string, unknown> | null): string | null {
  const fields = asRecord(extractionData?.fields);
  const direct = fields?.detected_document_type;
  if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim();

  const extraction = asRecord(extractionData?.extraction);
  const aiAssist = asRecord(extraction?.ai_assist_v1);
  const classification = asRecord(aiAssist?.classification);
  const assisted = classification?.detected_document_type;
  return typeof assisted === 'string' && assisted.trim().length > 0 ? assisted.trim() : null;
}

function assistedFamilyFromExtraction(extractionData: Record<string, unknown> | null): DocumentFamily | null {
  const extraction = asRecord(extractionData?.extraction);
  const aiAssist = asRecord(extraction?.ai_assist_v1);
  const classification = asRecord(aiAssist?.classification);
  const family = classification?.family;
  switch (family) {
    case 'contract':
    case 'invoice':
    case 'payment_recommendation':
    case 'ticket':
    case 'spreadsheet':
    case 'operational':
    case 'generic':
      return family;
    default:
      return null;
  }
}

function inferFamily(
  documentType: string | null,
  contentLayers: Record<string, unknown> | null,
  extractionData: Record<string, unknown> | null,
): DocumentFamily {
  const normalizedType = (
    detectedDocumentTypeFromExtraction(extractionData)
    ?? documentType
    ?? ''
  ).toLowerCase();
  if (normalizedType.includes('price_sheet') || normalizedType.includes('price sheet')) {
    return 'contract';
  }
  if (normalizedType.includes('transaction_data') || normalizedType.includes('transaction data')) {
    return 'spreadsheet';
  }
  const spreadsheet = asRecord(contentLayers?.spreadsheet);
  const detectedSheets = asRecord(spreadsheet?.detected_sheets);
  const sheets = asArray<Record<string, unknown>>(detectedSheets?.sheets);
  if (sheets.some((sheet) => sheet.classification === 'ticket_export')) {
    return 'ticket';
  }

  const assistedFamily = assistedFamilyFromExtraction(extractionData);
  if (assistedFamily) return assistedFamily;

  if (normalizedType.includes('payment_rec') || normalizedType.includes('payment_recommendation')) {
    return 'payment_recommendation';
  }
  if (normalizedType.includes('contract')) return 'contract';
  if (normalizedType.includes('invoice')) return 'invoice';
  if (normalizedType.includes('ticket')) return 'ticket';
  if (normalizedType.includes('spreadsheet') || normalizedType.includes('xlsx') || normalizedType.includes('xls')) {
    return 'spreadsheet';
  }
  return 'generic';
}

function parseEvidence(
  extractionData: Record<string, unknown> | null,
  contentLayers: Record<string, unknown> | null,
  documentId: string,
): EvidenceObject[] {
  const pdfLayer = asRecord(contentLayers?.pdf);
  const pdfEvidence = asArray<EvidenceObject>(pdfLayer?.evidence);
  const spreadsheetEvidence = asArray<EvidenceObject>(asRecord(contentLayers?.spreadsheet)?.evidence);
  const pdfText = asRecord(pdfLayer?.text);
  const pdfTextConfidence =
    typeof pdfText?.confidence === 'number'
      ? pdfText.confidence
      : (typeof pdfLayer?.confidence === 'number'
          ? pdfLayer.confidence as number
          : 0);
  const rehydratedPdfTextEvidence =
    pdfEvidence.length === 0
      ? asArray<Record<string, unknown>>(pdfText?.pages).flatMap((page, pageIndex) => {
          const pageNumber = typeof page.page_number === 'number' ? page.page_number : pageIndex + 1;
          return asArray<Record<string, unknown>>(page.plain_text_blocks).flatMap((block, blockIndex) => {
            const text = typeof block.text === 'string' ? block.text.trim() : '';
            if (!text) return [];
            const nearbyText =
              typeof block.nearby_text === 'string' && block.nearby_text.trim().length > 0
                ? block.nearby_text.trim()
                : undefined;
            return [{
              id:
                typeof block.id === 'string' && block.id.trim().length > 0
                  ? block.id
                  : `${documentId}:pdf:text:${pageNumber}:${blockIndex + 1}`,
              kind: 'text' as const,
              source_type: 'pdf' as const,
              source_document_id: documentId,
              description: `PDF text block on page ${pageNumber}`,
              text,
              location: {
                page: pageNumber,
                ...(nearbyText ? { nearby_text: nearbyText } : {}),
              },
              confidence: pdfTextConfidence,
              weak: pdfTextConfidence < 0.5,
              metadata: {
                source_document_id: documentId,
                source_extraction_path: 'pdf_content_layers',
                ...(typeof block.line_start === 'number' ? { line_start: block.line_start } : {}),
                ...(typeof block.line_end === 'number' ? { line_end: block.line_end } : {}),
              },
            } satisfies EvidenceObject];
          });
        })
      : [];
  const extraction = asRecord(extractionData?.extraction);
  const evidenceV1 = asRecord(extraction?.evidence_v1);
  const pageText = asArray<Record<string, unknown>>(evidenceV1?.page_text);
  const rawProvenanceContainer = extraction?.physical_page_provenance_v1;
  const provenanceCaptureState = resolveProvenanceCaptureState(rawProvenanceContainer);
  const provenanceContainer = asRecord(rawProvenanceContainer);
  // The extraction-level binding is independent evidence for validating each
  // persisted page row. Never derive this value from the coordinate under test.
  const persistedSourceArtifactId = typeof provenanceContainer?.source_artifact_id === 'string'
    ? provenanceContainer.source_artifact_id.trim()
    : '';
  const requiresProvenance = pageScopeApplies(provenanceCaptureState);
  const coordinatesByPage = new Map<number, PhysicalPageCoordinate[]>();
  const pageCoordinate = (
    page: Record<string, unknown>,
    pageNumber: number,
  ): PhysicalPageCoordinate => {
    const sourceMethod = typeof page.source_method === 'string' ? page.source_method : null;
    const sourceLayer: PageSourceLayer = sourceMethod === 'ocr'
      ? 'ocr'
      : sourceMethod === 'pdf_text'
        ? 'pdf_native_text'
        : 'legacy';
    const rehydrated = rehydratePhysicalPageCoordinate(page.physical_page_coordinate, {
      sourceDocumentId: documentId,
      sourceArtifactId: persistedSourceArtifactId,
      page: pageNumber,
      requiresProvenance,
      expectedSourceLayer: sourceLayer,
      fallbackSourceLayer: sourceLayer,
      artifactLocalIndex: pageNumber - 1,
    });
    if (
      requiresProvenance
      && sourceLayer === 'legacy'
      && rehydrated.status === 'rejected'
    ) {
      throw new Error(`Rejected required physical-page provenance: ${rehydrated.reason}`);
    }
    return rehydrated.coordinate;
  };
  for (const [pageIndex, page] of pageText.entries()) {
    const pageNumber = typeof page.page_number === 'number' ? page.page_number : pageIndex + 1;
    const coordinate = pageCoordinate(page, pageNumber);
    coordinatesByPage.set(pageNumber, [
      ...(coordinatesByPage.get(pageNumber) ?? []),
      coordinate,
    ]);
  }
  const coordinateForDerivedEvidence = (pageNumber: number): PhysicalPageCoordinate | undefined => {
    const parents = coordinatesByPage.get(pageNumber) ?? [];
    return parents.length === 0
      ? undefined
      : inheritPhysicalPageCoordinates(parents, { sourceLayer: 'table_artifact' });
  };
  const withPageProvenance = (evidence: EvidenceObject): EvidenceObject => {
    const pageNumber = evidence.location.page;
    const coordinate = pageNumber == null ? undefined : coordinateForDerivedEvidence(pageNumber);
    return coordinate ? { ...evidence, physical_page_coordinate: coordinate } : evidence;
  };
  const provenanceAwarePdfEvidence = pdfEvidence.map(withPageProvenance);
  const provenanceAwareRehydratedPdfTextEvidence = rehydratedPdfTextEvidence.map(withPageProvenance);
  const nativePdfArtifacts = pdfEvidence.length === 0 && pdfLayer
    ? buildEvidenceMap({
      sourceDocumentId: documentId,
      text: { pages: [], page_count: 0, combined_text: '', confidence: 0, gaps: [] },
      tables: {
        tables: asArray<PdfTable>(asRecord(pdfLayer.tables)?.tables)
          .filter((table) => Array.isArray(table.headers) && Array.isArray(table.rows)
            && table.rows.every((row) => Array.isArray(row.cells))),
        confidence: 0,
        gaps: [],
      },
      forms: { fields: asArray<PdfFormField>(asRecord(pdfLayer.forms)?.fields), confidence: 0, gaps: [] },
    }).evidence.map(withPageProvenance)
    : [];
  const legacy = pageText.map((page, index) => {
    const pageNum = typeof page.page_number === 'number' ? page.page_number : index + 1;
    return {
      id: `${documentId}:legacy:text:${pageNum}`,
      kind: 'text' as const,
      source_type: 'pdf' as const,
      source_document_id: documentId,
      description: `Legacy page text ${pageNum}`,
      text: typeof page.text === 'string' ? page.text : '',
      location: {
        page: pageNum,
      },
      confidence: 0.55,
      weak: true,
      physical_page_coordinate: pageCoordinate(page, pageNum),
      metadata: {
        source_document_id: documentId,
        source_extraction_path: 'legacy_evidence_v1_page_text',
        ...(typeof (page as { source_method?: unknown }).source_method === 'string'
          ? { source_method: (page as { source_method: string }).source_method }
          : {}),
      },
    };
  });

  if (pdfEvidence.length > 0 || rehydratedPdfTextEvidence.length > 0 || nativePdfArtifacts.length > 0 || spreadsheetEvidence.length > 0) {
    return withSourceDocument(
      [
        ...provenanceAwarePdfEvidence,
        ...provenanceAwareRehydratedPdfTextEvidence,
        ...nativePdfArtifacts,
        ...legacy,
        ...spreadsheetEvidence,
      ] as EvidenceObject[],
      documentId,
    );
  }

  return legacy;
}

function parseGaps(contentLayers: Record<string, unknown> | null): ExtractionGap[] {
  const pdfGaps = asArray<ExtractionGap>(asRecord(contentLayers?.pdf)?.gaps);
  const spreadsheetGaps = asArray<ExtractionGap>(asRecord(contentLayers?.spreadsheet)?.gaps);
  return [...pdfGaps, ...spreadsheetGaps];
}

/**
 * A source that produced nothing usable, or produced observations nothing acts
 * on, is said out loud: what could not be established, why, where, and what the
 * operator does next. Neither gap creates a value.
 */
function unconsumedSourceGaps(
  extraction: Record<string, unknown> | null,
  documentId: string,
  documentName: string,
): ExtractionGap[] {
  const gaps: ExtractionGap[] = [];
  if (extraction?.mode === 'binary_fallback') {
    gaps.push({
      id: `${documentId}:gap:format_not_read`,
      category: 'format_not_read',
      severity: 'critical',
      source: 'pipeline',
      message: `No content was read from "${documentName}" because this format is not extracted here. Its terms, amounts and parties are not established. Upload a PDF copy of the same document, or enter the needed facts with the source page cited.`,
    });
  }
  const observations = asArray<Record<string, unknown>>(
    asRecord(asRecord(extraction?.content_layers_v1)?.email_observations_v1)?.amendment_observations,
  );
  if (observations.length > 0) {
    // V1-13: the gap cites the proposing sentences exactly (observation, signal
    // and character range on the single email evidence page), the sections
    // they name, and the first sentence as written.
    const signals = asArray<Record<string, unknown>>(
      asRecord(asRecord(extraction?.content_layers_v1)?.email_observations_v1)?.signals,
    );
    const signalById = new Map(signals.map((signal) => [String(signal.signal_id), signal]));
    const evidenceRefs = observations.flatMap((observation) =>
      asArray<unknown>(observation.proposal_signal_ids).flatMap((signalId) => {
        const signal = signalById.get(String(signalId));
        const range = Array.isArray(signal?.page_range) ? signal.page_range : null;
        return signal
          ? [`email_observations_v1:${String(observation.observation_id)}:${String(signalId)}${range ? `@${range[0]}-${range[1]}` : ''}`]
          : [];
      }));
    const firstQuote = observations.flatMap((observation) =>
      asArray<unknown>(observation.proposal_signal_ids).map((signalId) => signalById.get(String(signalId))?.quote))
      .find((quote): quote is string => typeof quote === 'string' && quote.trim().length > 0);
    const sections = [...new Set(observations.flatMap((observation) =>
      asArray<unknown>(observation.referenced_sections).map(String)))];
    const amounts = observations.flatMap((observation) =>
      asArray<Record<string, unknown>>(observation.stated_amounts)
        .map((amount) => amount.expression)
        .filter((amount) => amount != null)
        .map(String));
    gaps.push({
      id: `${documentId}:gap:correspondence_amendment_unconfirmed`,
      category: 'correspondence_amendment_unconfirmed',
      severity: 'critical',
      source: 'pipeline',
      // Native email renders as one evidence page (lib/server/documentExtraction.ts).
      page: 1,
      ...(sections.length > 0 ? { section: sections.map((section) => `Section ${section}`).join(', ') } : {}),
      ...(firstQuote ? { nearby_text: firstQuote.trim().slice(0, 300) } : {}),
      ...(evidenceRefs.length > 0 ? { evidence_refs: evidenceRefs } : {}),
      message: `"${documentName}" is correspondence that proposes a contract change${amounts.length > 0 ? ` (amounts stated: ${amounts.join(', ')})` : ''}. It governs nothing, so the contract ceiling and rates are unchanged. Review the message against the related contract section, then obtain the formal amendment or record a human decision.`,
    });
  }
  return gaps;
}

function parseConfidence(contentLayers: Record<string, unknown> | null): number {
  const pdfConfidence = asRecord(contentLayers?.pdf)?.confidence;
  if (typeof pdfConfidence === 'number') return pdfConfidence;
  const spreadsheetConfidence = asRecord(contentLayers?.spreadsheet)?.confidence;
  if (typeof spreadsheetConfidence === 'number') return spreadsheetConfidence;
  return 0;
}

function buildExtractedRecord(contentLayers: Record<string, unknown> | null): Record<string, unknown> {
  const pdf = asRecord(contentLayers?.pdf);
  if (pdf) {
    const text = asRecord(pdf.text);
    const tables = asRecord(pdf.tables);
    const forms = asRecord(pdf.forms);
    return {
      source_kind: 'pdf',
      text_page_count: text?.page_count ?? null,
      text_confidence: text?.confidence ?? null,
      table_count: asArray<unknown>(tables?.tables).length,
      form_field_count: asArray<unknown>(forms?.fields).length,
    };
  }

  const spreadsheet = asRecord(contentLayers?.spreadsheet);
  if (spreadsheet) {
    const workbook = asRecord(spreadsheet.workbook);
    const normalizedTicketExport = asRecord(spreadsheet.normalized_ticket_export);
    const normalizedTransactionData = asRecord(spreadsheet.normalized_transaction_data);
    const summary = asRecord(normalizedTicketExport?.summary);
    const rollups = asRecord(normalizedTransactionData?.rollups);
    const distinctInvoiceNumbers = asArray<string>(rollups?.distinct_invoice_numbers);
    return {
      source_kind: 'xlsx',
      sheet_count: workbook?.sheet_count ?? null,
      workbook_confidence: workbook?.confidence ?? null,
      ticket_row_count: summary?.row_count ?? null,
      missing_quantity_rows: summary?.missing_quantity_rows ?? null,
      missing_rate_rows: summary?.missing_rate_rows ?? null,
      transaction_row_count: normalizedTransactionData?.row_count ?? null,
      total_extended_cost: rollups?.total_extended_cost ?? null,
      distinct_invoice_number_count: distinctInvoiceNumbers.length,
    };
  }

  return {};
}

function buildDocument(params: {
  id: string;
  documentType: string | null;
  documentName: string;
  documentTitle: string | null;
  extractionData: Record<string, unknown> | null;
  isPrimary: boolean;
}): ExtractedNodeDocument {
  const extraction = asRecord(params.extractionData?.extraction);
  const contentLayers = asRecord(extraction?.content_layers_v1);
  const evidenceV1 = asRecord(extraction?.evidence_v1);
  const fields = asRecord(params.extractionData?.fields);
  const typedFields = asRecord(fields?.typed_fields) ?? {};
  const structuredFields = asRecord(evidenceV1?.structured_fields) ?? {};
  const sectionSignals = asRecord(evidenceV1?.section_signals) ?? {};
  const evidence = parseEvidence(params.extractionData, contentLayers, params.id);
  const gaps = parseGaps(contentLayers);
  const sourceGaps = unconsumedSourceGaps(extraction, params.id, params.documentName);
  const textPreview = typeof extraction?.text_preview === 'string' ? extraction.text_preview : '';
  const correspondence = extraction?.mode === 'email'
    || extraction?.detected_document_type === 'email_correspondence'
    || fields?.detected_document_type === 'email_correspondence'
    || classifyContractualAuthority({
      title: params.documentTitle, name: params.documentName, document_type: params.documentType,
    }).authorityClass === 'correspondence';
  const family = correspondence ? 'generic' : inferFamily(params.documentType, contentLayers, params.extractionData);

  return {
    document_id: params.id,
    document_type: params.documentType,
    document_name: params.documentName,
    document_title: params.documentTitle,
    family,
    correspondence,
    is_primary: params.isPrimary,
    extraction_data: params.extractionData,
    typed_fields: correspondence ? {} : typedFields,
    structured_fields: correspondence ? {} : structuredFields,
    section_signals: correspondence ? {} : sectionSignals,
    text_preview: textPreview,
    evidence,
    gaps: sourceGaps.length > 0 || gaps.length > 0
      ? [...sourceGaps, ...gaps]
      : textPreview
        ? []
        : [{
            id: `gap:missing_context:${params.id}`,
            category: 'missing_context',
            severity: 'warning',
            message: 'No structured extraction content was available for this document.',
            source: 'pipeline',
          }],
    confidence: parseConfidence(contentLayers),
    content_layers: contentLayers,
    extracted_record: correspondence ? {} : buildExtractedRecord(contentLayers),
  };
}

export function extractNode(input: ExtractNodeInput): ExtractNodeOutput {
  const primaryDocument = buildDocument({
    id: input.documentId,
    documentType: input.documentType,
    documentName: input.documentName,
    documentTitle: input.documentTitle,
    extractionData: input.extractionData,
    isPrimary: true,
  });
  const relatedDocuments = input.relatedDocs.map((document) =>
    buildDocument({
      id: document.id,
      documentType: document.document_type,
      documentName: document.name,
      documentTitle: document.title ?? null,
      extractionData: document.extraction,
      isPrimary: false,
    }),
  );

  const evidence = [
    ...primaryDocument.evidence,
    ...relatedDocuments.flatMap((document) => document.evidence),
  ];
  const gaps = [
    ...primaryDocument.gaps,
    ...relatedDocuments.flatMap((document) => document.gaps),
  ];
  const confidenceCandidates = [
    primaryDocument.confidence,
    ...relatedDocuments.map((document) => document.confidence),
  ].filter((value) => value > 0);

  return {
    primaryDocument,
    relatedDocuments,
    evidence,
    gaps,
    confidence: confidenceCandidates.length > 0
      ? Number((confidenceCandidates.reduce((sum, value) => sum + value, 0) / confidenceCandidates.length).toFixed(3))
      : 0,
  };
}
