import { normalizeVendorName, type RateScheduleItem, type ValidatorFactRecord } from '@/lib/validator/shared';

/** A document party must resolve to the same normalized legal name. */
function samePartyName(left: string, right: string): boolean {
  const normalized = normalizeVendorName(left);
  return normalized != null && normalized === normalizeVendorName(right);
}

export const RATE_PARTY_CONTRACTOR_FACT_KEYS = ['contractor_name', 'vendor_name'] as const;

export type RateSchedulePartyWithheldReason =
  | 'other_party'
  | 'party_unattributed'
  | 'project_contractor_unknown'
  | 'contract_applicability_unproven';

export type RateSchedulePartyWithheldDocument = Readonly<{
  documentId: string;
  reason: RateSchedulePartyWithheldReason;
  documentContractor: string | null;
  projectContractor: string | null;
  withheldRowIds: readonly string[];
}>;

export type RateSchedulePartyPartition = Readonly<{
  items: readonly RateScheduleItem[];
  withheld: readonly RateSchedulePartyWithheldDocument[];
}>;

function factString(fact: ValidatorFactRecord | undefined): string | null {
  if (!fact || fact.extractionConflict) return null;
  return typeof fact.value === 'string' && fact.value.trim() ? fact.value.trim() : null;
}

/** The current contractor value of one document, from its effective facts (operator corrections included). */
export function documentContractorName(
  factsByDocumentId: ReadonlyMap<string, readonly ValidatorFactRecord[]>,
  documentId: string,
): string | null {
  const facts = factsByDocumentId.get(documentId) ?? [];
  for (const key of RATE_PARTY_CONTRACTOR_FACT_KEYS) {
    const value = factString(facts.find((fact) => fact.key === key));
    if (value) return value;
  }
  return null;
}

/** The project contractor: the one contractor every governing contract document names, else null. */
export function projectContractorName(
  factsByDocumentId: ReadonlyMap<string, readonly ValidatorFactRecord[]>,
  contractDocumentIds: readonly string[],
): string | null {
  const names = contractDocumentIds
    .map((documentId) => documentContractorName(factsByDocumentId, documentId))
    .filter((name): name is string => name != null);
  if (names.length === 0) return null;
  return names.every((name) => samePartyName(name, names[0]!)) ? names[0]! : null;
}

export function partitionRateScheduleItemsByParty(params: {
  items: readonly RateScheduleItem[];
  factsByDocumentId: ReadonlyMap<string, readonly ValidatorFactRecord[]>;
  contractDocumentIds: readonly string[];
  applicableDocumentIds?: ReadonlySet<string>;
  assembledPricingRows?: readonly { readonly sourceDocumentId: string | null; readonly id: string }[];
}): RateSchedulePartyPartition {
  const assembledDocIds = (params.assembledPricingRows ?? [])
    .map((row) => row.sourceDocumentId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const documentIds = [...new Set([
    ...params.items.map((item) => item.source_document_id),
    ...assembledDocIds,
  ])];
  if (documentIds.length === 0) return { items: params.items, withheld: [] };
  const governing = new Set(params.contractDocumentIds);

  const contractorByDocument = new Map(documentIds.map((documentId) =>
    [documentId, documentContractorName(params.factsByDocumentId, documentId)] as const));
  const named = [...contractorByDocument.values()].filter((name): name is string => name != null);
  const distinctParties = new Set(named.map(normalizeVendorName).filter(Boolean));
  const unattributedOutsideGoverning = documentIds.filter((documentId) =>
    !governing.has(documentId) && contractorByDocument.get(documentId) == null);

  const projectContractor = projectContractorName(params.factsByDocumentId, params.contractDocumentIds);
  const keptDocuments = new Set<string>();
  const withheld: RateSchedulePartyWithheldDocument[] = [];
  for (const documentId of documentIds) {
    const documentContractor = contractorByDocument.get(documentId) ?? null;
    let reason: RateSchedulePartyWithheldReason | null = null;
    const applicable = params.applicableDocumentIds?.has(documentId);
    if (projectContractor && documentContractor && !samePartyName(documentContractor, projectContractor)) {
      reason = 'other_party';
    } else if (applicable === false) {
      reason = 'contract_applicability_unproven';
    } else if (projectContractor == null && (distinctParties.size > 1 || (!governing.has(documentId) && applicable && documentContractor))) {
      reason = 'project_contractor_unknown';
    } else if (projectContractor && !documentContractor && !governing.has(documentId)
      && (distinctParties.size > 1 || (!applicable && (named.length > 0 || unattributedOutsideGoverning.length > 1)))) {
      reason = 'party_unattributed';
    }
    if (reason == null) {
      keptDocuments.add(documentId);
      continue;
    }
    const itemRowIds = params.items.filter((item) => item.source_document_id === documentId).map((item) => item.record_id);
    const assembledRowIds = (params.assembledPricingRows ?? [])
      .filter((row) => row.sourceDocumentId === documentId)
      .map((row) => row.id);
    withheld.push({
      documentId,
      reason,
      documentContractor,
      projectContractor,
      withheldRowIds: itemRowIds.length > 0 ? itemRowIds : [...new Set(assembledRowIds)],
    });
  }
  return { items: params.items.filter((item) => keptDocuments.has(item.source_document_id)), withheld };
}
