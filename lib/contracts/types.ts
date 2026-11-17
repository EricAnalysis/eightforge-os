import type { GeometryCellRef } from '@/lib/extraction/tableGeometry';
import type { PricingSourceEligibilityDiagnostics } from '@/lib/contracts/pricingSourceScope';

export const LANGUAGE_ENGINE_FIELDS_VERSION_V1 = 'language_engine_fields:v1';
export const CLAUSE_PATTERN_LIBRARY_VERSION_V1 = 'clause_pattern_library:v1';
export const COVERAGE_LIBRARY_VERSION_V1 = 'coverage_library:v1';

export type ContractObjectFamily =
  | 'contract_identity'
  | 'term_model'
  | 'activation_model'
  | 'scope_model'
  | 'pricing_model'
  | 'documentation_model'
  | 'compliance_model'
  | 'payment_model';

export type ContractFieldState =
  | 'explicit'
  | 'derived'
  | 'conditional'
  | 'conflicted'
  | 'missing_critical';

export type ContractValueType =
  | 'text'
  | 'boolean'
  | 'number'
  | 'date'
  | 'currency'
  | 'duration';

export type ContractCriticality = 'P1' | 'P2' | 'P3';

export type ContractDownstreamDependency =
  | 'activation'
  | 'decisioning'
  | 'workflow_generation'
  | 'billing_review'
  | 'reimbursement_logic'
  | 'operator_review';

export type ContractFieldId =
  | 'contractor_name'
  | 'owner_name'
  | 'contract_number'
  | 'solicitation_number'
  | 'executed_date'
  | 'effective_date'
  | 'initial_term_length'
  | 'expiration_date'
  | 'activation_trigger_type'
  | 'authorization_required'
  | 'performance_start_basis'
  | 'mobilization_sla'
  | 'rate_schedule_present'
  | 'rate_schedule_pages'
  | 'pricing_applicability'
  | 'contract_ceiling'
  | 'contract_ceiling_type'
  | 'no_guarantee_quantity'
  | 'disposal_fee_treatment'
  | 'monitoring_required'
  | 'billing_documentation_required'
  | 'fema_eligibility_gate';

export type ContractCeilingType = 'total' | 'rate_based' | 'none';

export interface LanguageEngineFieldDefinition {
  field_id: ContractFieldId;
  label: string;
  object_family: ContractObjectFamily;
  value_type: ContractValueType;
  aliases: string[];
  states_allowed: ContractFieldState[];
  criticality: ContractCriticality;
  downstream_dependency: ContractDownstreamDependency[];
  confidence_rules: string[];
  derivation_rules: string[];
  question_rule_ids: string[];
}

export type ClausePatternFamily =
  | 'execution_based_term'
  | 'ntp_activation'
  | 'task_order_activation'
  | 'disaster_triggered_activation'
  | 'renewal_option'
  | 'unit_rate_schedule'
  | 'not_to_exceed'
  | 'no_guarantee_quantity'
  | 'pass_through_disposal'
  | 'monitoring_dependency'
  | 'ticket_load_documentation'
  | 'fema_eligibility_restriction'
  | 'mobilization_deadline'
  | 'insurance_bond_requirements'
  | 'subcontract_controls'
  | 'audit_record_retention'
  | 'termination_convenience_or_cause';

export interface ClausePatternDefinition {
  pattern_id: string;
  pattern_name: string;
  family: ClausePatternFamily;
  trigger_phrases: string[];
  semantic_slots: string[];
  document_zones: string[];
  confidence_rules: string[];
  conflict_rules: string[];
  question_rules: string[];
  example_variants: string[];
}

export interface DetectedClausePattern {
  pattern_id: string;
  pattern_name: string;
  family: ClausePatternFamily;
  confidence: number;
  evidence_anchors: string[];
  semantic_slots: Record<string, unknown>;
  matched_phrases: string[];
  conflict: boolean;
}

export type ContractDocumentTypeProfile = 'fema_disaster_recovery_debris_contract';
export type ContractCoverageFamily =
  | 'term_and_activation'
  | 'pricing_and_payment'
  | 'scope_and_services'
  | 'documentation_and_compliance'
  | 'contract_formation';

export type ContractExtractionQuality = 'strong' | 'partial' | 'weak' | 'missing';
export type ContractEvidenceDistribution =
  | 'none'
  | 'same_page'
  | 'multi_page'
  | 'exhibit_only'
  | 'table_only';

export interface ContractCoverageDefinition {
  coverage_id: string;
  family: ContractCoverageFamily;
  clause_family: string;
  expected_for_doc_type: boolean;
  criticality: ContractCriticality;
  minimum_extraction_quality: ContractExtractionQuality;
  downstream_dependency: ContractDownstreamDependency[];
  operator_review_if: string[];
}

export interface ContractCoverageResult extends ContractCoverageDefinition {
  found: boolean;
  extraction_quality: ContractExtractionQuality;
  evidence_count: number;
  evidence_distribution: ContractEvidenceDistribution;
  operator_review_required: boolean;
  evidence_anchors: string[];
}

export type ContractIssueType =
  | 'missing_required_clause'
  | 'derived_value_requires_confirmation'
  | 'conflicting_evidence'
  | 'conditional_without_trigger_status'
  | 'pricing_applicability_unclear'
  | 'documentation_prerequisite_unclear'
  | 'fema_gate_ambiguous';

export interface ContractIssue {
  issue_id: string;
  issue_type: ContractIssueType;
  priority: ContractCriticality;
  field_ids: ContractFieldId[];
  pattern_ids: string[];
  reason: string;
  evidence_anchors: string[];
  resolution_effect: string;
}

export interface ContractSuppressedIssueTrace {
  issue_id: string;
  reason: string;
}

export interface ContractIssueAnchorSummary {
  issue_id: string;
  field_ids: ContractFieldId[];
  anchor_count: number;
  anchor_ids: string[];
  anchor_previews: string[];
}

export interface ContractAnalysisTrace {
  detected_pattern_ids: string[];
  coverage_gap_ids: string[];
  emitted_issue_ids: string[];
  suppressed_issues: ContractSuppressedIssueTrace[];
  issue_anchor_summary: ContractIssueAnchorSummary[];
}

export interface ContractRateScheduleRow {
  header_semantics?: Readonly<{ status: 'human_selected'; candidate_id: string; review_id: string }>;
  /** Present only for a row read under a proven header carried from an earlier page (v3). */
  inherited_header?: Readonly<{
    status: 'carried'; signature_digest: string; source_page: number; carried_from_page: number; continuation_page: number;
  }>;
  /** Present only for a row read from one table segment of a page printing several qualifying headers (v4). */
  table_segment?: Readonly<{
    segment_index: number; segment_count: number; header_y: number; header_observation_ids: readonly string[];
  }>;
  row_id: string;
  description: string | null;
  unit: string | null;
  rate: number | null;
  quantity?: number | null;
  quantity_text?: string | null;
  total_amount?: number | null;
  origin_destination?: string | null;
  category: string | null;
  source_category?: string | null;
  /** The row's own supporting Category cell; never amount or pricing-anchor evidence. */
  source_category_evidence?: Readonly<{
    column_index: number;
    header_text: string;
    raw_text: string;
    source_refs: readonly import('@/lib/extraction/pdf/pagePricedScheduleReconstruction').PricedScheduleCellSourceRef[];
  }>;
  canonical_category?: string | null;
  category_confidence?: number | null;
  page: number | null;
  source_anchor_ids: string[];
  rate_raw: string | null;
  material_type: string | null;
  unit_type: string | null;
  rate_amount: number | null;
  source_kind?: 'exhibit_a_table' | 'exhibit_a_text_recovery' | 'structural_table' | 'professional_services_table' | 'tdot_appendix_b_stitched_table' | 'mdot_section_905_bid_schedule' | 'page_priced_schedule';
  confidence?: 'high' | 'medium' | 'needs_review';
  raw_cells?: string[];
  raw_text?: string;
  /**
   * Exact accepted reconstruction-cell membership for non-authoritative
   * reasoning presentation. This is source structure, not a semantic result.
   */
  pricing_cell_evidence?: Array<{
    source_cell_role: 'description' | 'unit' | 'origin_destination' | 'rate';
    source_observation_ids: string[];
    authored_raw_text: string;
  }>;
  /**
   * Gate 3 native-table provenance: the published pdf.tables row this row was
   * read from, and each value-bearing cell by its verified adjacent position
   * (with the observation ids it was built from, when every token carried
   * one). The served description is derived by a named, versioned rule.
   */
  table_cell_evidence?: {
    table_id: string;
    table_row_id: string;
    description_rule: string;
    /** Gate 3 semantic roles: where the unit came from (a unit column, or the rate header's own basis). */
    unit_basis?: 'unit_column' | 'rate_header';
    cells: Array<{
      role: 'description' | 'unit' | 'origin_destination' | 'rate';
      column_index: number;
      authored_raw_text: string;
      source_observation_ids: string[] | null;
    }>;
  };
  geometry_refs?: GeometryCellRef[];
  // OCR engine recognition confidence (0-1) for the rate cell specifically,
  // when the rate was extracted from an ocr_fallback (Tesseract) table cell.
  // Null/undefined when the rate came from native pdfjs text or a source
  // with no per-token OCR confidence available (e.g. multi-line text-recovery
  // variants). Never used to auto-correct or suppress a rate -- only to gate
  // a needs_review flag when independently low.
  rate_ocr_confidence?: number | null;
  /**
   * Whether `rate` is pricing authority. When present it is decisive: a row
   * whose authority is `review_required` publishes no rate, and no consumer
   * may re-derive one from `rate_raw` / `raw_text`.
   */
  rate_authority?: import('@/lib/contracts/rateAuthority').ContractRateAuthority;
  authoredValueCorrection?: boolean;
  recovery_reason?: string;
  category_requires_review?: boolean;
  category_resolution_status?: 'resolved' | 'requires_review' | string;
  category_resolution_reason?: string;
}

// ─── Batch 7: runtime type graduation ────────────────────────────────────────
// These 5 types are fixture-proven concepts graduated from the mock corpus seam
// into the runtime ContractAnalysis type. They are OPTIONAL and INERT — the engine
// does not populate them yet. They exist to enable:
//   - future engine population without type changes
//   - Batch 8 decision rule consumption
//   - fixture harness opt-in comparison as the engine starts emitting values

export type ContractDocumentShape =
  | 'executed_contract'
  | 'bafo_response'
  | 'amendment'
  | 'task_order'
  | 'invoice'
  | 'unknown';

export type ContractDomain =
  | 'debris_removal'
  | 'waterway_maintenance';

export type AuthorizationState =
  | 'confirmed'
  | 'conditional'
  | 'missing';

export interface ActivationGate {
  gate_type: string;
  satisfied: boolean;
  description?: string;
}

export interface QuantityLevels {
  estimate?: number | null;
  authorized?: number | null;
  actual?: number | null;
}

export interface ContractFieldAnalysis {
  field_id: ContractFieldId;
  label: string;
  object_family: ContractObjectFamily;
  value_type: ContractValueType;
  value: unknown;
  state: ContractFieldState;
  criticality: ContractCriticality;
  confidence: number | null;
  evidence_anchors: string[];
  source_fact_ids: string[];
  pattern_ids: string[];
  notes: string[];
}

export type ContractFieldAnalysisMap = Partial<Record<ContractFieldId, ContractFieldAnalysis>>;

export interface ContractAnalysisResult {
  document_id: string;
  document_family: 'contract';
  document_type_profile: ContractDocumentTypeProfile | null;
  language_engine_version: string;
  pattern_library_version: string;
  coverage_library_version: string;
  contract_identity: ContractFieldAnalysisMap;
  term_model: ContractFieldAnalysisMap;
  activation_model: ContractFieldAnalysisMap;
  scope_model: ContractFieldAnalysisMap;
  pricing_model: ContractFieldAnalysisMap;
  documentation_model: ContractFieldAnalysisMap;
  compliance_model: ContractFieldAnalysisMap;
  payment_model: ContractFieldAnalysisMap;
  rate_schedule_rows?: ContractRateScheduleRow[];
  /** Non-authoritative, page/source-bound reasons pricing was withheld. */
  pricing_authority_diagnostics?: readonly import('@/lib/extraction/pdf/pricedScheduleAuthority').PricingAuthorityDiagnostic[];
  /** Deterministic Phase 3A pricing-source scope and observation classifications. */
  pricing_source_eligibility?: PricingSourceEligibilityDiagnostics;
  /** Immutable pricing-scope record bound into A1 for contract_rate_rows (Gate 3). */
  pricing_scope_record?: import('@/lib/contracts/contractPricingScopeRecord').ContractPricingScopeRecordV1;
  /** Non-blocking comparison when persisted and independently reconstructed modern rows coexist. */
  pricing_reconstruction_parity?: {
    status: 'match' | 'mismatch';
    persisted_row_count: number;
    reconstructed_row_count: number;
  };
  clause_patterns_detected: DetectedClausePattern[];
  coverage_status: ContractCoverageResult[];
  issues: ContractIssue[];
  trace_summary: ContractAnalysisTrace;
  // Batch 7: optional inert fields — not populated by the engine yet.
  // Available for Batch 8 decision rules and fixture harness opt-in comparison.
  document_shape?: ContractDocumentShape;
  contract_domain?: ContractDomain;
  authorization_state?: AuthorizationState;
  activation_gates?: ActivationGate[];
  quantity_levels?: QuantityLevels;
  // Batch 11 (C1): using_agency_name — graduated as optional inert field.
  // Not populated by the engine. Available for fixture harness opt-in comparison.
  // The using_agency_collapsed_into_client failure mode documents the known engine gap.
  using_agency_name?: string;
}

// ─── Batch 8: operational decision output types ───────────────────────────────
// Produced by evaluateOperationalDecisions in lib/contracts/contractDecisions.ts.
// Exported here so engine, task generation (Batch 9), and adapters share one type.

export interface EvidenceReference {
  field: string;
  value: unknown;
  source_description: string;
}

export interface OperationalDecision {
  rule_id: string;
  severity: 'critical' | 'high' | 'medium' | 'info';
  action: string;
  evidence: EvidenceReference[];
  operator_message: string;
}

// ─── Batch 9: generated task output type ─────────────────────────────────────
// Produced by generateOperationalTasks in lib/contracts/contractTaskGeneration.ts.
// Runtime-only shape. Not persistence-backed in this batch.

export interface GeneratedOperationalTask {
  task_id: string;
  source_rule_id: string;
  source_decision: OperationalDecision;
  title: string;
  description: string;
  assignee_role: string;
  priority: 'urgent' | 'high' | 'standard';
  due_logic: 'immediate' | '24_hours' | '72_hours';
  category: string;
  evidence_links: EvidenceReference[];
  status: 'pending';
}
