import type { RelatedDocInput } from '@/lib/documentIntelligence';
import type { RatePageRange } from '@/lib/contracts/parseRatePageRanges';
import type { ContractAnalysisResult } from '@/lib/contracts/types';
import type { DocumentFactReviewRow } from '@/lib/documentFactReviews';
import type { AnchoredInvoiceOverride } from '@/lib/invoices/invoiceFactOverrides';
import type { EvidenceObject, ExtractionGap } from '@/lib/extraction/types';
import type {
  ClaimEvidenceDiagnostic,
  ClaimEvidenceRejection,
} from '@/lib/extraction/claimEvidence/claimSupport';
import type {
  DetectedEntity,
  DocumentFamily,
  DocumentSummary,
  FlowTask,
  IntelligenceKeyFact,
  NormalizedDecision,
  SuggestedQuestion,
} from '@/lib/types/documentIntelligence';

/** Normalize-stage classification for facts produced or blocked by derivation rules. */
export type DerivationStatus = 'success' | 'calculated' | 'upstream_missing' | 'low_confidence';

/** Traceability for derived contract dates: which upstream field blocked or supplied the anchor. */
export interface FactDerivationDependency {
  /** Pipeline fact key the derivation depended on (e.g. executed_date). */
  source_field: string;
  /** When the value reuses another fact's anchor (e.g. term_start copied from executed_date). */
  anchor_inheritance?: string;
}

export interface PipelineFact {
  id: string;
  key: string;
  label: string;
  value: unknown;
  display_value: string;
  confidence: number;
  evidence_refs: string[];
  gap_refs: string[];
  missing_source_context: string[];
  source_document_id: string;
  document_family: DocumentFamily;
  /** Direct anchors or supporting inputs for a deterministic calculation. */
  evidence_resolution?: 'primary' | 'value_fallback' | 'derived_inputs' | 'none';
  /**
   * Why a value carries no supporting evidence (claimEvidence/claimSupport):
   * source unavailable or unreadable, not explicitly present, ambiguous or
   * contradictory, another document's evidence, or text of another role.
   * Set only when the fact has a value and no evidence was attached.
   */
  evidence_diagnostic?: ClaimEvidenceDiagnostic;
  /**
   * Evidence that contained the value but was not attached, with the reason
   * (bounded). Kept so an operator can open the rejected text and page.
   */
  evidence_rejections?: ClaimEvidenceRejection[];
  /**
   * Machine-only classification (not a separate ledger fact). Example: rate/price agreement with no overall cap.
   * Surfaced on the parent fact in the document intelligence view model for operators and retained for debug/evals.
   */
  machine_classification?: string | null;
  /**
   * When contractor identity resolution replaces the pipeline-normalized contractor string,
   * preserves the pre-resolution fact value (typically OCR / structured fallback) for machine traceability.
   */
  identity_resolution_source_value?: string | null;
  derivation_status?: DerivationStatus;
  derivation_dependency?: FactDerivationDependency;
}

export interface PipelineAuditNote {
  id: string;
  stage: 'extract' | 'normalize' | 'decision' | 'action' | 'audit';
  status: 'info' | 'warning' | 'critical';
  message: string;
  evidence_refs?: string[];
  fact_refs?: string[];
}

export interface PipelineNodeTrace {
  node: 'extract' | 'normalize' | 'decision' | 'action' | 'audit';
  status: 'completed' | 'failed';
  summary: string;
  gap_count: number;
  evidence_count?: number;
  fact_count?: number;
  decision_count?: number;
  action_count?: number;
  /** Sum of source_refs across decisions after normalization (citation breadth). */
  evidence_citation_count?: number;
}

export interface ExtractedNodeDocument {
  correspondence?: boolean;
  document_id: string;
  document_type: string | null;
  document_name: string;
  document_title: string | null;
  family: DocumentFamily;
  is_primary: boolean;
  extraction_data: Record<string, unknown> | null;
  typed_fields: Record<string, unknown>;
  structured_fields: Record<string, unknown>;
  section_signals: Record<string, unknown>;
  text_preview: string;
  evidence: EvidenceObject[];
  gaps: ExtractionGap[];
  confidence: number;
  content_layers: Record<string, unknown> | null;
  extracted_record: Record<string, unknown>;
}

export interface NormalizedNodeDocument extends ExtractedNodeDocument {
  facts: PipelineFact[];
  fact_map: Record<string, PipelineFact>;
}

export interface PipelineDecision extends NormalizedDecision {
  confidence: number;
  evidence_objects: EvidenceObject[];
  missing_source_context: string[];
}

export interface SkillExecutionInput {
  primaryDocument: NormalizedNodeDocument;
  relatedDocuments: NormalizedNodeDocument[];
  projectName: string | null;
  allEvidenceById: Map<string, EvidenceObject>;
  contractAnalysis?: ContractAnalysisResult | null;
  invoiceOverrides?: readonly AnchoredInvoiceOverride[];
}

export interface SkillExecutionOutput {
  decisions: PipelineDecision[];
  actions: FlowTask[];
  audit_notes: PipelineAuditNote[];
}

export interface DocumentFamilySkill {
  documentFamily: 'contract' | 'invoice' | 'ticket' | 'payment_recommendation';
  requiredFacts: string[];
  decisionRules: string[];
  actionGenerationRules: string[];
  evidenceExpectations: string[];
  reviewTriggers: string[];
  run(input: SkillExecutionInput): SkillExecutionOutput;
}

export interface ExtractNodeInput {
  documentId: string;
  documentType: string | null;
  documentName: string;
  documentTitle: string | null;
  projectName: string | null;
  extractionData: Record<string, unknown> | null;
  relatedDocs: RelatedDocInput[];
  invoiceOverrides?: readonly AnchoredInvoiceOverride[];
  /**
   * Pre-loaded operator fact reviews for this document.
   * When provided, facts with derivation_status
   * 'calculated' that have been confirmed or corrected
   * by an operator are upgraded to 'success' before
   * contract intelligence analysis.
   * Optional: omit for non-project or test contexts —
   * pipeline behavior is identical to before this field
   * when reviews are absent or empty.
   */
  confirmedFactReviews?: DocumentFactReviewRow[];
  /**
   * Operator-supplied rate schedule page hints from contract_upload_guidance,
   * captured at upload time. Optional: omit when no guidance row exists —
   * pipeline behavior is identical to before this field when absent.
   */
  rateSchedulePageHints?: number[];
  /** Raw persisted ranges retained for fail-closed scope validation. */
  rateSchedulePageRanges?: RatePageRange[] | null;
}

export interface ExtractNodeOutput {
  primaryDocument: ExtractedNodeDocument;
  relatedDocuments: ExtractedNodeDocument[];
  evidence: EvidenceObject[];
  gaps: ExtractionGap[];
  confidence: number;
}

export interface NormalizeNodeOutput {
  primaryDocument: NormalizedNodeDocument;
  relatedDocuments: NormalizedNodeDocument[];
  evidence: EvidenceObject[];
  gaps: ExtractionGap[];
  confidence: number;
  facts: Record<string, unknown>;
  extracted: Record<string, unknown>;
  contractAnalysis?: ContractAnalysisResult | null;
}

export interface DecisionNodeOutput extends NormalizeNodeOutput {
  skill: DocumentFamilySkill | null;
  decisions: PipelineDecision[];
  actions: FlowTask[];
  audit_notes: PipelineAuditNote[];
}

export interface ActionNodeOutput extends DecisionNodeOutput {
  decision_task_ids: Map<string, string[]>;
}

export interface AuditNodeOutput extends ActionNodeOutput {
  node_traces: PipelineNodeTrace[];
  summary: DocumentSummary;
  key_facts: IntelligenceKeyFact[];
  entities: DetectedEntity[];
  suggested_questions: SuggestedQuestion[];
}

export interface DocumentPipelineResult extends AuditNodeOutput {
  handled: boolean;
}
