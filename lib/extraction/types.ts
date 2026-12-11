import type { PhysicalPageCoordinate } from '@/lib/extraction/provenance/physicalPageCoordinate';

export type ExtractionGapSeverity = 'info' | 'warning' | 'critical';

export interface ExtractionGap {
  id: string;
  category: string;
  severity: ExtractionGapSeverity;
  message: string;
  source: 'pdf' | 'xlsx' | 'pipeline';
  page?: number;
  sheet?: string;
  row?: number;
  section?: string;
  label?: string;
  nearby_text?: string;
  /** Machine citations for what the gap is about (e.g. `email_observations_v1:obs-1:sig-2@120-260`). */
  evidence_refs?: string[];
}

export interface EvidenceLocation {
  page?: number;
  sheet?: string;
  row?: number;
  column?: string;
  /** 0-based column index within the sheet header row when known. */
  column_index?: number;
  section?: string;
  label?: string;
  nearby_text?: string;
  header_context?: string[];
  bounding_box?: {
    x_min: number;
    x_max: number;
    y_min: number;
    y_max: number;
  };
}

export type EvidenceValue = string | number | boolean | null;

/** Provenance for a single evidence span (required on every ingested object). */
export interface EvidenceSourceMetadata {
  /** Document row / upload this span was extracted from. */
  source_document_id: string;
  /** Parser path, e.g. pdf_text_layer, ocr, legacy_page_text, xlsx_workbook. */
  source_extraction_path?: string;
}

export interface EvidenceObject {
  id: string;
  kind:
    | 'text'
    | 'table'
    | 'table_row'
    | 'pdf_layout_token'
    | 'form_field'
    | 'sheet'
    | 'sheet_row'
    | 'sheet_cell';
  source_type: 'pdf' | 'xlsx';
  description: string;
  text?: string;
  value?: EvidenceValue;
  location: EvidenceLocation;
  confidence: number;
  weak: boolean;
  /** Always set at extraction ingest; also copied into metadata.source_document_id when metadata is present. */
  source_document_id: string;
  /** Immutable source artifact when the evidence was created with captured provenance. */
  source_artifact_id?: string;
  /** Validated physical-page provenance when the persisted evidence supplies it. */
  physical_page_coordinate?: PhysicalPageCoordinate;
  metadata?: Record<string, unknown>;
}
