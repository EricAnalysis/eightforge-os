// lib/types/extractionSchemas.ts
// Typed extraction schemas per document type for EightForge OS.
// These drive both heuristic extraction and (later) OpenAI structured prompts.

// ── Shared sub-types ─────────────────────────────────────────────────────────

export type RateTableEntry = {
  material_type: string | null;
  unit: string | null; // "per ton", "per cubic yard", "per mile", "hourly"
  rate_amount: number | null; // parsed numeric value
  rate_raw: string; // original text snippet
};

export type InvoiceLineItem = {
  line_code: string | null;
  line_description: string | null;
  quantity: number | null;
  unit: string | null;
  /** Origin/destination as the line states it ("From DMS to FDS"); never the unit. */
  route?: string | null;
  unit_price: number | null;
  /**
   * A unit price the source stated but the parser withheld from `unit_price`
   * because quantity × it contradicts the stated extension. Kept so the
   * invoice ledger reports the line as inconsistent instead of unchecked.
   */
  rejected_unit_price?: number | null;
  line_total: number | null;
  billing_rate_key: string | null;
  description_match_key: string | null;
  material?: string | null;
  service_item?: string | null;
  canonical_category?: string | null;
  category_confidence?: number | null;
  description?: string | null; // compatibility alias
  total?: number | null; // compatibility alias
  evidence_refs?: string[];
  raw_text?: string | null;
};

export type InvoiceLineItemAnchor = {
  group_index: number;
  line_code: string | null;
  description_match_key: string | null;
  evidence_refs: string[];
  raw_text: string | null;
};

export type InvoiceEvidenceAnchors = {
  invoice_totals_section: string[];
  invoice_number: string[];
  service_period: string[];
  line_item_groups: InvoiceLineItemAnchor[];
};

export type InvoiceRawSections = {
  invoice_number_text: string | null;
  service_period_text: string | null;
  invoice_totals_text: string | null;
  /**
   * The labelled role total_amount was read from. 'subtotal_fallback' means the
   * invoice states no total or amount due and total_amount copies the subtotal.
   */
  total_amount_basis?: 'stated_total' | 'current_due' | 'subtotal_fallback' | null;
};

export type Finding = {
  finding_text: string;
  severity: 'info' | 'warning' | 'critical' | null;
};

// ── Per-document-type schemas ────────────────────────────────────────────────

export type ContractExtraction = {
  schema_type: 'contract';
  vendor_name: string | null;
  contract_date: string | null;
  effective_date: string | null;
  expiration_date: string | null;
  termination_clause: string | null;
  rate_table: RateTableEntry[];
  material_types: string[];
  hauling_rates: string[];
  tipping_fees: string[];
  fema_reference: boolean;
  insurance_requirements: string | null;
  bonding_requirements: string | null;
  /**
   * Every role-labeled date in the source (lib/extraction/contractDateRoles.ts):
   * agreement/execution, effective, notice to proceed, contract-time start,
   * expiration, scheduled completion, letting, award, amendment. Observations
   * only; never A2 candidates (objects are not flattened into fact rows).
   */
  date_roles?: ContractDateRoleObservation[];
  /** Source-backed duration, renewal and conditional-effectiveness statements, as written. */
  term_observations?: ContractTermStatement[];
  /**
   * Every identifier the document states, typed by the scheme its own label
   * declares (Edison, SWC, agreement, memorandum, amendment, purchase order,
   * unqualified contract number), each occurrence with context and physical
   * page when known. Relationship evidence only; never an A2 candidate.
   */
  contract_identifiers?: ContractIdentifierObservationRecord[];
  /**
   * Base-contract schemes (Edison, SWC) the document states with two or more
   * different values, each occurrence with its context and page. Routed to an
   * authorized human decision; never resolved or ranked automatically.
   */
  identifier_conflicts?: ContractIdentifierConflictObservation[];
};

export type ContractIdentifierOccurrenceRecord = {
  value: string;
  context: string;
  offset: number;
  label_text?: string;
  page?: number | null;
  listed?: boolean;
  list_truncated?: boolean;
};

export type ContractIdentifierObservationRecord = {
  kind: 'edison' | 'swc' | 'agreement' | 'memorandum' | 'amendment' | 'purchase_order' | 'contract_number';
  label: string;
  value: string;
  occurrences: ReadonlyArray<ContractIdentifierOccurrenceRecord>;
};

export type ContractIdentifierConflictObservation = {
  kind: 'edison' | 'swc';
  label: string;
  values: readonly string[];
  occurrences: ReadonlyArray<ContractIdentifierOccurrenceRecord>;
};

export type ContractDateRoleObservation = {
  role: 'executed' | 'agreement' | 'effective' | 'notice_to_proceed' | 'contract_time_start' | 'expiration'
    | 'scheduled_completion' | 'letting' | 'bid' | 'award' | 'amendment';
  value: string;
  iso: string | null;
  label: string;
  qualifier: 'subject_to_extension' | 'conditional_on_approval' | null;
};

export type ContractTermStatement = {
  kind: 'duration' | 'renewal' | 'conditional_effectiveness';
  text: string;
  amount: number | null;
  unit: 'day' | 'month' | 'year' | null;
  anchor: 'execution' | 'effective_date' | 'notice_to_proceed' | 'award' | null;
};

export type InvoiceExtraction = {
  schema_type: 'invoice';
  invoice_number: string | null;
  invoice_number_raw?: string | null;
  invoice_number_normalized?: string | null;
  invoice_status: string | null;
  invoice_date: string | null;
  period_start: string | null;
  period_end: string | null;
  period_through: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
  vendor_name: string | null;
  client_name: string | null;
  line_items: InvoiceLineItem[];
  line_item_count: number | null;
  subtotal_amount: number | null;
  total_amount: number | null;
  current_amount_due?: number | null; // compatibility alias for billed total
  payment_terms: string | null;
  po_number: string | null;
  evidence_anchors?: InvoiceEvidenceAnchors | null;
  raw_sections?: InvoiceRawSections | null;
};

export type ReportExtraction = {
  schema_type: 'report';
  report_type: string | null;
  reporting_period: string | null;
  findings: Finding[];
  metrics: Record<string, string | number> | null;
  compliance_status: string | null;
  author: string | null;
  date: string | null;
};

// ── Discriminated union ──────────────────────────────────────────────────────

export type TypedExtraction =
  | ContractExtraction
  | InvoiceExtraction
  | ReportExtraction;

export type SupportedDocumentType = 'contract' | 'price_sheet' | 'invoice' | 'report';
