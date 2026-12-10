import { normalizeVendorName, type RateScheduleItem, type ValidatorFactRecord } from '@/lib/validator/shared';

/**
 * Two names for the same party: equal under the Validator's vendor-name
 * normalization (case, punctuation, abbreviations, entity suffix), or one a
 * whole-word prefix of the other of at least two words. Stricter than
 * `partiesClearlyDifferent` on purpose: here a match admits a document's rates.
 */
function samePartyName(left: string, right: string): boolean {
  const a = normalizeVendorName(left);
  const b = normalizeVendorName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.split(' ').length >= 2 && longer.startsWith(`${shorter} `);
}

/**
 * V1-11 / R-25: party-consistent rate selection.
 *
 * A project may hold several priced documents from different parties, for
 * example the price sheets every bidder submitted (PPDR). Rates apply only to
 * the party that holds the contract. When the rate rows come from documents
 * that name two or more different contractors, only the rows whose document
 * names the project's contractor price this run. Rows from another bidder, and
 * rows from a document that names no contractor, are withheld, each with a
 * diagnostic that names the document and its current contractor value. The
 * operator path is a contractor_name fact correction on that document (or on
 * the contract, when the project contractor is unknown); the next run selects
 * again from the corrected facts.
 *
 * Nothing is inferred from content or row counts.
 *
 * FRI independent acceptance (2026-12-06): the partition no longer switches
 * off for a single rate document or a single named party. With an
 * established project contractor, a rate document naming another party is
 * withheld even when it is the only one, and an unattributed rate document is
 * withheld beside any attributed one (or beside other unattributed ones
 * outside the governing contract). A governing contract document is
 * attributed to the project contractor by definition. Without an established
 * project contractor, competing named parties withhold everything, as before.
 */

export const RATE_PARTY_CONTRACTOR_FACT_KEYS = ['contractor_name', 'vendor_name'] as const;

export type RateSchedulePartyWithheldReason =
  | 'other_party'
  | 'party_unattributed'
  | 'project_contractor_unknown';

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
}): RateSchedulePartyPartition {
  const documentIds = [...new Set(params.items.map((item) => item.source_document_id))];
  if (documentIds.length === 0) return { items: params.items, withheld: [] };
  const governing = new Set(params.contractDocumentIds);

  const contractorByDocument = new Map(documentIds.map((documentId) =>
    [documentId, documentContractorName(params.factsByDocumentId, documentId)] as const));
  const named = [...contractorByDocument.values()].filter((name): name is string => name != null);
  const distinctParties = named.filter((name, index) =>
    named.findIndex((other) => samePartyName(other, name)) === index);
  const unattributedOutsideGoverning = documentIds.filter((documentId) =>
    !governing.has(documentId) && contractorByDocument.get(documentId) == null);

  const projectContractor = projectContractorName(params.factsByDocumentId, params.contractDocumentIds);
  // No established project contractor: only competing named parties can be
  // shown to conflict; a single party (or none named) cannot be partitioned.
  if (projectContractor == null && distinctParties.length < 2) return { items: params.items, withheld: [] };

  const keptDocuments = new Set<string>();
  const withheld: RateSchedulePartyWithheldDocument[] = [];
  for (const documentId of documentIds) {
    const documentContractor = contractorByDocument.get(documentId) ?? null;
    let reason: RateSchedulePartyWithheldReason | null;
    if (projectContractor == null) {
      reason = 'project_contractor_unknown';
    } else if (documentContractor == null) {
      reason = governing.has(documentId)
        ? null
        : (named.length > 0 || unattributedOutsideGoverning.length > 1) ? 'party_unattributed' : null;
    } else {
      reason = samePartyName(documentContractor, projectContractor) ? null : 'other_party';
    }
    if (reason == null) {
      keptDocuments.add(documentId);
      continue;
    }
    withheld.push({
      documentId,
      reason,
      documentContractor,
      projectContractor,
      withheldRowIds: params.items.filter((item) => item.source_document_id === documentId).map((item) => item.record_id),
    });
  }
  return { items: params.items.filter((item) => keptDocuments.has(item.source_document_id)), withheld };
}
