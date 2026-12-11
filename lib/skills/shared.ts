import { qualifiedEvidenceKey } from '@/lib/extraction/claimEvidence/evidenceIdentity';
import { canSupplyStandaloneContractPricing } from '@/lib/contracts/instrumentAuthority';
import { identifierConflictsFromTypedFields } from '@/lib/extraction/contractIdentifiers';
import type { EvidenceObject } from '@/lib/extraction/types';
import type {
  NormalizedNodeDocument,
  PipelineDecision,
  PipelineFact,
} from '@/lib/pipeline/types';
import { normalizeVendorName } from '@/lib/validator/shared';
import type {
  DecisionAction,
  DecisionActionTargetType,
  DecisionActionType,
  FlowTask,
} from '@/lib/types/documentIntelligence';

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

export function getFact(
  document: NormalizedNodeDocument,
  key: string,
): PipelineFact | null {
  return document.fact_map[key] ?? null;
}

export function getStringFact(
  document: NormalizedNodeDocument,
  key: string,
): string | null {
  const fact = getFact(document, key);
  return typeof fact?.value === 'string' && fact.value.trim().length > 0
    ? fact.value.trim()
    : null;
}

export function getNumberFact(
  document: NormalizedNodeDocument,
  key: string,
): number | null {
  const fact = getFact(document, key);
  return typeof fact?.value === 'number' && Number.isFinite(fact.value)
    ? fact.value
    : null;
}

export function getBooleanFact(
  document: NormalizedNodeDocument,
  key: string,
): boolean | null {
  const fact = getFact(document, key);
  return typeof fact?.value === 'boolean' ? fact.value : null;
}

export function getArrayFact<T>(
  document: NormalizedNodeDocument,
  key: string,
): T[] {
  const fact = getFact(document, key);
  return Array.isArray(fact?.value) ? (fact.value as T[]) : [];
}

export function findRelatedDocument(
  documents: NormalizedNodeDocument[],
  family: NormalizedNodeDocument['family'],
): NormalizedNodeDocument | null {
  return documents.find((document) => document.family === family) ?? null;
}

/**
 * Contract-reference namespaces. A contract number, a purchase-order number,
 * a bid / solicitation number and a Statewide Contract (SWC) number are
 * different identifiers even when their digits coincide.
 */
export type ContractReferenceNamespace = 'contract' | 'edison' | 'po' | 'bid' | 'swc';

// Run on whitespace-collapsed text so optional separators cannot repeatedly
// scan the same whitespace run.
const STATED_NUMBER_RE =
  /\b(edison(?: contracts?)?|statewide contracts?|swc|contract|agreement|p\.? ?o\.?|purchase order|bid|solicitation) ?(?:no\.?|number|num\.?|#) ?[:#]? ?([A-Z0-9][A-Z0-9./-]{2,})/gi;

function referenceNamespace(label: string): ContractReferenceNamespace {
  const normalized = label.toLowerCase().replace(/[^a-z]/g, '');
  if (normalized === 'contract' || normalized === 'agreement') return 'contract';
  if (normalized.startsWith('edison')) return 'edison';
  if (normalized === 'po' || normalized === 'purchaseorder') return 'po';
  if (normalized === 'swc' || normalized.startsWith('statewide')) return 'swc';
  return 'bid';
}

/**
 * Contract, agreement, PO, bid or SWC numbers a document states in its own
 * text, normalized and namespaced (`contract:89633`, `po:89633`). Read only
 * from labelled references: a bare number is not a contract number, and a PO
 * number never matches a contract number with the same digits.
 */
export function statedContractReferences(document: NormalizedNodeDocument): Set<string> {
  const texts = [
    document.text_preview ?? '',
    ...(document.evidence ?? []).map((evidence) => evidence.text ?? ''),
  ];
  const references = new Set<string>();
  for (const text of texts) {
    for (const match of text.replace(/\s+/g, ' ').matchAll(STATED_NUMBER_RE)) {
      const raw = match[2]!;
      const namespace = referenceNamespace(match[1]!);
      if (raw.length > 64) {
        references.add(`${namespace}:`);
        continue;
      }
      const value = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
      // At least one digit: "Contract No. Agreement" is not a number.
      if (value.length >= 3 && /\d/.test(value)) references.add(`${namespace}:${value}`);
    }
  }
  return references;
}

function referenceNamespaces(references: Set<string>): Set<string> {
  return new Set([...references].map((reference) => reference.split(':')[0]!));
}

function hasUnresolvedReferences(references: Set<string>): boolean {
  return [...references].some((reference) => reference.endsWith(':'))
    || referenceNamespaces(references).size !== references.size;
}

/**
 * Same legal party: equal once normalized with the Validator's vendor-name
 * normalizer (the comparator the rate-schedule party partition uses), so the
 * binding and the Validator never disagree about who a party is. An
 * abbreviated substring of a different entity is not the same party.
 */
function sameBindingParty(left: string, right: string): boolean {
  const normalized = normalizeVendorName(left);
  return normalized != null && normalized === normalizeVendorName(right);
}

/**
 * The contract an invoice bills against, or null. In order:
 * 1. an explicit contract / PO / bid / SWC number the invoice states that
 *    exactly one contract states too, in the same namespace;
 * 2. the billed party, when exactly one contract names the same legal entity;
 * 3. the only contract, when it names no contractor and the invoice states no
 *    number it fails to carry.
 * A contract that states a different number in a namespace the invoice states
 * is contradicted and is never reached through the party: a wrong identity
 * does not fall through to a weaker claim. A number and a party that point at
 * different contracts, or several candidates, leave the invoice unbound. It is
 * never bound by upload or id order; an unbound invoice is a visible gap, not
 * a guess.
 *
 * Provenance: claude/field-relational-intelligence a3ec591, cd62a5a (binding
 * part), 7615202.
 */
export function findBoundContract(
  primary: NormalizedNodeDocument,
  related: NormalizedNodeDocument[],
): NormalizedNodeDocument | null {
  const party = (document: NormalizedNodeDocument): string => {
    const value = document.fact_map.contractor_name?.value;
    return typeof value === 'string' ? value.trim() : '';
  };
  const invoiceReferences = statedContractReferences(primary);
  const invoiceNamespaces = referenceNamespaces(invoiceReferences);
  if (hasUnresolvedReferences(invoiceReferences)) return null;
  const allContracts = related.filter((document) => document.family === 'contract' && !document.correspondence
    && canSupplyStandaloneContractPricing({
      title: document.document_title, name: document.document_name, document_type: document.document_type,
    }));
  const identifiedContracts = allContracts.map((document) => ({
    document,
    references: statedContractReferences(document),
  }));
  const eligible = identifiedContracts.filter(({ document, references }) =>
    !hasUnresolvedReferences(references) && identifierConflictsFromTypedFields(document.typed_fields).length === 0);
  const billed = party(primary);

  if (invoiceReferences.size > 0) {
    const numberMatches = identifiedContracts.filter(({ references }) =>
      [...references].some((reference) => invoiceReferences.has(reference)));
    if (numberMatches.length === 1) {
      const match = numberMatches[0]!;
      if (!eligible.includes(match)) return null;
      const byNumberParty = party(match.document);
      // The number decides unless the billed party contradicts it.
      const partyContradicted = billed !== '' && byNumberParty !== '' && !sameBindingParty(byNumberParty, billed);
      const referenceContradicted = [...match.references].some((reference) =>
        invoiceNamespaces.has(reference.split(':')[0]!) && !invoiceReferences.has(reference));
      const missingBaseReference = [...invoiceReferences].some((reference) =>
        /^(?:contract|edison|swc):/.test(reference) && !match.references.has(reference));
      return partyContradicted || referenceContradicted || missingBaseReference ? null : match.document;
    }
    if (numberMatches.length > 1) return null;
    if (['contract', 'edison', 'swc'].some((namespace) => invoiceNamespaces.has(namespace))) return null;
  }

  // No number matched: a contract stating a different number in a namespace
  // the invoice also states is contradicted, not a party fallback.
  const contracts = eligible.filter(({ references }) =>
    ![...referenceNamespaces(references)].some((namespace) => invoiceNamespaces.has(namespace)))
    .map(({ document }) => document);
  if (contracts.length === 0) return null;

  if (!billed) {
    return allContracts.length === 1 && contracts.length === 1 && invoiceReferences.size === 0 ? contracts[0]! : null;
  }
  const partyMatches = contracts.filter((document) => {
    const name = party(document);
    return name !== '' && sameBindingParty(name, billed);
  });
  if (partyMatches.length === 1) return partyMatches[0]!;
  // A single contract naming no contractor does not contradict the invoice.
  return allContracts.length === 1 && contracts.length === 1 && invoiceReferences.size === 0
    && !party(contracts[0]!) ? contracts[0]! : null;
}

export function evidenceForFact(
  fact: PipelineFact | null,
  evidenceById: Map<string, EvidenceObject>,
): EvidenceObject[] {
  if (!fact || fact.evidence_diagnostic) return [];
  // A ref is the fact's own document's evidence: resolve it through that
  // document, and never accept a bare-id hit that carries another document's
  // identity (evidence ids are only unique within a document).
  const documentId = fact.source_document_id;
  return fact.evidence_refs
    .map((id) => {
      const qualified = documentId ? evidenceById.get(qualifiedEvidenceKey(documentId, id)) : undefined;
      if (qualified) return qualified;
      const bare = evidenceById.get(id);
      if (!bare) return null;
      return !documentId || !bare.source_document_id || bare.source_document_id === documentId ? bare : null;
    })
    .filter((evidence): evidence is EvidenceObject => evidence != null);
}

/** Resolve evidence objects by id with stable de-duplication order. */
export function collectEvidenceByIds(
  ids: string[],
  evidenceById: Map<string, EvidenceObject>,
  documentId: string,
): EvidenceObject[] {
  const out: EvidenceObject[] = [];
  const seen = new Set<EvidenceObject>();
  for (const id of ids) {
    const bare = evidenceById.get(id);
    const evidence = evidenceById.get(qualifiedEvidenceKey(documentId, id))
      ?? (bare?.source_document_id === documentId ? bare : undefined);
    if (!evidence || seen.has(evidence)) continue;
    seen.add(evidence);
    out.push(evidence);
  }
  return out;
}

/** First N evidence objects from a related normalized document (for cross-doc decisions). */
export function relatedEvidencePreview(
  document: NormalizedNodeDocument | null,
  limit: number,
): EvidenceObject[] {
  if (!document?.evidence.length) return [];
  return document.evidence.slice(0, limit);
}

/** Target fields for the primary pipeline document (contract / invoice / ticket / pay rec). */
export function documentActionTarget(document: NormalizedNodeDocument): Pick<
  DecisionAction,
  'target_object_id' | 'target_label'
> {
  return {
    target_object_id: document.document_id,
    target_label: document.document_title ?? document.document_name,
  };
}

/**
 * Single-step operator action with a consistent DecisionAction shape across document skills.
 */
export function skillPrimaryAction(input: {
  id: string;
  type: DecisionActionType;
  target_object_type: DecisionActionTargetType;
  target_object_id?: string | null;
  target_label: string;
  description: string;
  expected_outcome: string;
}): DecisionAction {
  return {
    id: input.id,
    type: input.type,
    target_object_type: input.target_object_type,
    target_object_id: input.target_object_id ?? null,
    target_label: input.target_label,
    description: input.description,
    expected_outcome: input.expected_outcome,
    resolvable: false,
  };
}

export function primaryActionOnDocument(
  document: NormalizedNodeDocument,
  partial: Omit<DecisionAction, 'target_object_id' | 'target_label' | 'resolvable'>,
): DecisionAction {
  const target = documentActionTarget(document);
  return skillPrimaryAction({
    ...partial,
    target_object_id: target.target_object_id,
    target_label: target.target_label,
  });
}

export function makeDecision(input: {
  id: string;
  family: PipelineDecision['family'];
  severity: PipelineDecision['severity'];
  title: string;
  detail: string;
  confidence: number;
  fact_refs?: string[];
  evidence_objects?: EvidenceObject[];
  evidence_basis?: PipelineDecision['evidence_basis'];
  /** Machine citations (evidence_v1 paths, xrefs) prepended before evidence object ids. */
  extra_source_refs?: string[];
  missing_source_context?: string[];
  rule_id?: string;
  field_key?: string;
  expected_location?: string;
  observed_value?: string | number | null;
  expected_value?: string | number | null;
  impact?: string;
  reason?: string;
  primary_action?: PipelineDecision['primary_action'];
  suggested_actions?: PipelineDecision['suggested_actions'];
  reconciliation_scope?: PipelineDecision['reconciliation_scope'];
}): PipelineDecision {
  const evidenceObjects = input.evidence_objects ?? [];
  const ownersById = new Map<string, Set<string>>();
  for (const item of evidenceObjects) {
    const owners = ownersById.get(item.id) ?? new Set<string>();
    owners.add(item.source_document_id);
    ownersById.set(item.id, owners);
  }
  const evidenceIds = evidenceObjects.map((item) =>
    (ownersById.get(item.id)?.size ?? 0) > 1 ? qualifiedEvidenceKey(item.source_document_id, item.id) : item.id,
  );
  const extras = input.extra_source_refs ?? [];
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const ref of [...extras, ...evidenceIds]) {
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    merged.push(ref);
  }
  return {
    id: input.id,
    family: input.family,
    severity: input.severity,
    title: input.title,
    detail: input.detail,
    confidence: input.confidence,
    fact_refs: input.fact_refs ?? [],
    evidence_objects: input.evidence_objects ?? [],
    ...(input.evidence_basis ? { evidence_basis: input.evidence_basis } : {}),
    missing_source_context: input.missing_source_context ?? [],
    rule_id: input.rule_id,
    field_key: input.field_key,
    expected_location: input.expected_location,
    observed_value: input.observed_value,
    expected_value: input.expected_value,
    impact: input.impact,
    reason: input.reason,
    primary_action: input.primary_action,
    suggested_actions: input.suggested_actions,
    source_refs: merged,
    reconciliation_scope: input.reconciliation_scope,
  };
}

export function makeTask(input: {
  id: string;
  title: string;
  priority: FlowTask['priority'];
  verb: FlowTask['verb'];
  entity_type: FlowTask['entity_type'];
  flow_type: FlowTask['flow_type'];
  expected_outcome: string;
  source_decision_ids: string[];
  scope?: string;
}): FlowTask {
  return {
    id: input.id,
    title: input.title,
    verb: input.verb,
    entity_type: input.entity_type,
    scope: input.scope,
    expected_outcome: input.expected_outcome,
    priority: input.priority,
    auto_safe: false,
    source_decision_ids: input.source_decision_ids,
    flow_type: input.flow_type,
  };
}
