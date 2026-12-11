import { classifyContractualAuthority } from '@/lib/contracts/instrumentAuthority';
import { canonicalizeRelationshipType } from '@/lib/documentPrecedence';
import {
  amendmentNumberFromIdentity,
  detectNumberedAmendmentReferences,
} from '@/lib/validator/amendmentReferences';
import {
  isRuleEnabled,
  makeEvidenceInput,
  makeFinding,
  normalizeVendorName,
  partiesClearlyDifferent,
  type ProjectValidatorInput,
  type ValidatorFindingResult,
} from '@/lib/validator/shared';

/**
 * B7.1 (D7): a numbered amendment that the project's own documents reference
 * but that the project does not contain.
 *
 * Deterministic and advisory:
 * - scans the page text of contract-family documents and invoices only;
 * - recognizes explicit numbered references only (see `amendmentReferences.ts`);
 * - a reference is satisfied only by project evidence: an amendment document
 *   identified with that number by its own title or file name, where the
 *   document is resolved as an amendment or is the source of an `amends`
 *   relationship. Nothing is inferred from chronology;
 * - a document's references to its own number are ignored;
 * - one finding per missing amendment number per project, citing up to
 *   `MAX_EVIDENCE_LOCATIONS` page locations in deterministic order.
 * It never creates relationships and never calls AI.
 */

export const REFERENCED_AMENDMENT_MISSING_RULE_ID = 'SOURCES_REFERENCED_AMENDMENT_MISSING';
export const MAX_EVIDENCE_LOCATIONS = 10;
/** FRI V1-12: an instrument (change order, amendment) citing a base document's stated identifier. */
export const CITED_INSTRUMENT_UNLINKED_RULE_ID = 'SOURCES_CITED_INSTRUMENT_UNLINKED';
/** Evidence field names the relationship-proposal generator reads (lib/relationshipProposalCandidates.ts). */
export const CITED_IDENTIFIER_FIELD = 'cited_identifier';
export const CITED_TARGET_FIELD = 'cited_instrument_target';
export const CITED_PARTY_FIELD = 'party_consistency';
export const CITED_EFFECTIVE_DATE_FIELD = 'instrument_effective_date';
export const CITED_CONTRACT_NUMBER_FIELD = 'contract_number_consistency';

const CATEGORY = 'required_sources';

type Location = { documentId: string; page: number; offset: number; matchedText: string };

function compareLocations(left: Location, right: Location): number {
  return left.documentId.localeCompare(right.documentId, 'en-US')
    || left.page - right.page
    || left.offset - right.offset;
}

const MAX_REFERENCE_SCAN_PAGES = 200;
const MAX_REFERENCE_PAGE_CHARS = 32_768;
const MAX_REFERENCE_DOC_CHARS = 262_144;

function boundedOrderedPages(
  pages: readonly { page: number; text: string }[],
): Array<{ page: number; text: string }> {
  const ordered = [...pages]
    .sort((left, right) => left.page - right.page)
    .slice(0, MAX_REFERENCE_SCAN_PAGES);
  const result: Array<{ page: number; text: string }> = [];
  let remaining = MAX_REFERENCE_DOC_CHARS;
  for (const entry of ordered) {
    if (remaining <= 0) break;
    const text = (entry.text ?? '').slice(0, Math.min(MAX_REFERENCE_PAGE_CHARS, remaining));
    if (text.length === 0) continue;
    remaining -= text.length;
    result.push({ page: entry.page, text });
  }
  return result;
}

/** Documents resolved as amendments, or that are the amending side of an `amends` relationship. */
function amendmentDocumentIds(input: ProjectValidatorInput): Set<string> {
  const ids = new Set<string>(input.truthCategoryDocumentIds.amendments ?? []);
  for (const family of input.precedenceFamilies) {
    for (const document of family.documents) {
      if (document.resolved_role === 'contract_amendment' || document.resolved_subtype === 'amendment') ids.add(document.id);
    }
  }
  for (const relationship of input.documentRelationships) {
    if (canonicalizeRelationshipType(relationship.relationship_type) === 'amends') ids.add(relationship.source_document_id);
  }
  return ids;
}

export function runDocumentReferenceRules(input: ProjectValidatorInput): ValidatorFindingResult[] {
  return [...runReferencedAmendmentRules(input), ...runCitedInstrumentRules(input)];
}

function runReferencedAmendmentRules(input: ProjectValidatorInput): ValidatorFindingResult[] {
  if (!isRuleEnabled(input.ruleStateByRuleId, REFERENCED_AMENDMENT_MISSING_RULE_ID)) return [];
  const pageTextByDocument = input.documentPageText;
  if (!pageTextByDocument || pageTextByDocument.size === 0) return [];

  const documentById = new Map(input.documents.map((document) => [document.id, document] as const));
  const identityByDocument = new Map<string, number>();
  const satisfied = new Set<number>();
  const amendments = amendmentDocumentIds(input);
  const recordById = new Map((input.precedenceFamilies ?? []).flatMap((family) => family.documents)
    .map((document) => [document.id, document] as const));
  for (const document of input.documents) {
    const identity = amendmentNumberFromIdentity(document.title, document.name);
    if (identity == null) continue;
    identityByDocument.set(document.id, identity);
    // "RE: Amendment No. 2" or a draft of it does not supply the amendment.
    if (amendments.has(document.id) && classifyContractualAuthority(recordById.get(document.id) ?? document).binding) {
      satisfied.add(identity);
    }
  }

  const scanned = [...new Set([
    ...input.familyDocumentIds.contract,
    ...(input.truthCategoryDocumentIds.amendments ?? []),
    ...input.familyDocumentIds.invoice,
    ...input.governingDocumentIds.invoice,
  ])].filter((documentId) => documentById.has(documentId)).sort((left, right) => left.localeCompare(right, 'en-US'));

  const locationsByNumber = new Map<number, Location[]>();
  for (const documentId of scanned) {
    const ownNumber = identityByDocument.get(documentId);
    const pages = boundedOrderedPages(pageTextByDocument.get(documentId) ?? []);
    for (const { page, text } of pages) {
      for (const reference of detectNumberedAmendmentReferences(text)) {
        if (reference.number === ownNumber || satisfied.has(reference.number)) continue;
        const locations = locationsByNumber.get(reference.number) ?? [];
        locations.push({ documentId, page, offset: reference.offset, matchedText: reference.matchedText });
        locationsByNumber.set(reference.number, locations);
      }
    }
  }

  return [...locationsByNumber.entries()]
    .sort(([left], [right]) => left - right)
    .map(([number, locations]) => {
      const ordered = locations.slice().sort(compareLocations);
      // One cited location per page: the first reference on it.
      const perPage = ordered.filter((location, index) => index === 0
        || location.documentId !== ordered[index - 1]!.documentId || location.page !== ordered[index - 1]!.page);
      const documents = new Set(perPage.map((location) => location.documentId)).size;
      return makeFinding({
        projectId: input.project.id,
        ruleId: REFERENCED_AMENDMENT_MISSING_RULE_ID,
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'project',
        subjectId: `${input.project.id}:amendment:${number}`,
        field: 'referenced_amendment',
        expected: `Amendment No. ${number} in the project documents`,
        actual: `not found; referenced on ${perPage.length} page${perPage.length === 1 ? '' : 's'} in ${documents} document${documents === 1 ? '' : 's'}`,
        actionEligible: true,
        decisionEligible: false,
        evidence: perPage.slice(0, MAX_EVIDENCE_LOCATIONS).map((location) => makeEvidenceInput({
          evidence_type: 'document_reference',
          source_document_id: location.documentId,
          source_page: location.page,
          field_name: 'amendment_reference',
          field_value: location.matchedText,
          note: `References Amendment No. ${number}, which is not in the project.`,
        })),
      });
    });
}

/**
 * FRI V1-12: an instrument that cites another project document's identifier
 * but is not linked to it.
 *
 * - Instrument: a dependent binding instrument by its own identity
 *   (lib/contracts/instrumentAuthority.ts): a change order, amendment,
 *   modification, supplemental agreement or memorandum of understanding, not
 *   already the source of an `amends`, `supersedes` or `duplicate_of`
 *   relationship. Correspondence, proposals, drafts and authorization records
 *   are never instruments here: citing a contract does not make them one.
 * - Stated identifier: a labelled contract / agreement / project / bid /
 *   solicitation / SWC / EWA number in a binding contract-family document's own
 *   page text (`PROJECT NO. EWA 90015-26` states `90015-26`), at least five
 *   digits. A bare number in a base document is never its identifier.
 * - The instrument's page text contains that identifier as a whole token.
 *
 * Advisory and never authority: the finding cites both pages, records
 * contractor and contract-number consistency (the shared party comparison the
 * ceiling resolver uses) and the instrument's effective date as stated or
 * `not stated`. Several documents stating the same identifier are a tie and
 * are listed, never chosen. An instrument whose labelled citations no binding
 * project document states is retained as unresolved, with the next step. The
 * relationship-proposal generator turns a finding with exactly one target and
 * no identity conflict into a non-authoritative `amends` proposal; only the
 * operator's link_relationship action creates the relationship.
 */
const LABELLED_IDENTIFIER_RE = /\b(?:contract|agreement|project|bid|solicitation|swc|ewa) ?(?:nos?\.?|number|num\.?|#) ?[:#]? ?(?:[A-Z]{2,5} )?([A-Z]{0,4}\d[A-Z0-9]{0,31}(?:[-/.][A-Z0-9]{1,32}){0,7})/gi;
const IDENTIFIER_TOKEN_RE = /[A-Za-z0-9]+(?:[-/.][A-Za-z0-9]+)*/g;
const MIN_IDENTIFIER_DIGITS = 5;
const MAX_IDENTIFIER_LENGTH = 64;
const MAX_IDENTIFIER_SEGMENTS = 8;
const MAX_STATED_IDENTIFIERS_PER_DOC = 64;
const MAX_KNOWN_IDENTIFIERS = 256;
const MAX_CITATION_PAGES = 4;
const EXCERPT_RADIUS = 60;
const EFFECTIVE_DATE_KEYS = ['effective_date', 'execution_date', 'executed_date', 'change_order_date'] as const;
const CONTRACTOR_KEYS = ['contractor_name', 'vendor_name'] as const;
const CONTRACT_NUMBER_KEYS = ['contract_number'] as const;

function countDigits(value: string): number {
  let digits = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 48 && code <= 57) digits += 1;
  }
  return digits;
}

function excerptAround(text: string, start: number, end: number): string {
  const from = Math.max(0, start - EXCERPT_RADIUS);
  const to = Math.min(text.length, end + EXCERPT_RADIUS);
  return text.slice(from, to).trim().slice(0, 300);
}

function normalizedBoundedPages(
  pages: readonly { page: number; text: string }[],
): Array<{ page: number; normalized: string }> {
  return boundedOrderedPages(pages).map(({ page, text }) => ({
    page,
    normalized: text.replace(/\s+/g, ' '),
  }));
}

/** Labelled identifiers a document's page text states, with the first page and text stating each. */
function statedIdentifiersFromNormalizedPages(
  pages: readonly { page: number; normalized: string }[],
): Map<string, { page: number; text: string }> {
  const stated = new Map<string, { page: number; text: string }>();
  for (const { page, normalized } of pages) {
    for (const match of normalized.matchAll(LABELLED_IDENTIFIER_RE)) {
      const identifier = (match[1] ?? '').replace(/[-/.]+$/, '').toUpperCase();
      if (identifier.length > MAX_IDENTIFIER_LENGTH || countDigits(identifier) < MIN_IDENTIFIER_DIGITS) continue;
      if (!stated.has(identifier)) {
        stated.set(identifier, { page, text: match[0].trim().slice(0, 300) });
        if (stated.size >= MAX_STATED_IDENTIFIERS_PER_DOC) return stated;
      }
    }
  }
  return stated;
}

function collectCitedIdentifierMatches(
  pages: readonly { page: number; normalized: string }[],
  knownIdentifiers: ReadonlySet<string>,
): Map<string, Array<{ page: number; excerpt: string }>> {
  const citationsByIdentifier = new Map<string, Array<{ page: number; excerpt: string }>>();
  if (knownIdentifiers.size === 0) return citationsByIdentifier;

  for (const { page, normalized } of pages) {
    const matchedOnPage = new Set<string>();
    for (const match of normalized.matchAll(IDENTIFIER_TOKEN_RE)) {
      const rawToken = match[0];
      const matchStart = match.index ?? 0;
      if (countDigits(rawToken) < MIN_IDENTIFIER_DIGITS) continue;
      const upperToken = rawToken.toUpperCase();

      // Collect segment start offsets (beginning of token and after each [-/.]).
      const segmentStarts: number[] = [0];
      for (let idx = 0; idx < upperToken.length; idx += 1) {
        const ch = upperToken.charCodeAt(idx);
        if (ch === 45 || ch === 46 || ch === 47) {
          segmentStarts.push(idx + 1);
        }
      }
      const firstCandidateIndex = Math.max(0, segmentStarts.length - MAX_IDENTIFIER_SEGMENTS);
      for (let segIdx = firstCandidateIndex; segIdx < segmentStarts.length; segIdx += 1) {
        const relStart = segmentStarts[segIdx]!;
        const suffixLen = upperToken.length - relStart;
        if (suffixLen > MAX_IDENTIFIER_LENGTH || suffixLen < MIN_IDENTIFIER_DIGITS) continue;
        const candidate = relStart === 0 ? upperToken : upperToken.slice(relStart);
        if (matchedOnPage.has(candidate) || !knownIdentifiers.has(candidate)) continue;
        if (countDigits(candidate) < MIN_IDENTIFIER_DIGITS) continue;
        matchedOnPage.add(candidate);
        const existing = citationsByIdentifier.get(candidate) ?? [];
        if (existing.length < MAX_CITATION_PAGES) {
          existing.push({
            page,
            excerpt: excerptAround(normalized, matchStart + relStart, matchStart + upperToken.length),
          });
          citationsByIdentifier.set(candidate, existing);
        }
      }
    }
  }
  return citationsByIdentifier;
}

/** One unconflicted fact value; a fact with competing observations is not a stated value. */
function stringFact(input: ProjectValidatorInput, documentId: string, keys: readonly string[]): string | null {
  for (const key of keys) {
    const fact = input.factsByDocumentId?.get(documentId)?.find((entry) => entry.key === key);
    if (fact?.extractionConflict) return null;
    if (typeof fact?.value === 'string' && fact.value.trim().length > 0) return fact.value.trim();
  }
  return null;
}

const identifierKey = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]+/g, '');

/** The same identifier, with or without a leading program prefix ("EWA 90015-26" and "90015-26"). */
function sameIdentifier(left: string, right: string): boolean {
  const a = identifierKey(left);
  const b = identifierKey(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return /\d/.test(shorter) && longer.endsWith(shorter)
    && /^[A-Z]+$/.test(longer.slice(0, longer.length - shorter.length));
}

type IdentityStatus = 'consistent' | 'conflict' | 'unknown';

function partyStatus(instrumentParty: string | null, baseParty: string | null): IdentityStatus {
  if (!instrumentParty || !baseParty) return 'unknown';
  if (partiesClearlyDifferent(instrumentParty, baseParty)) return 'conflict';
  const left = normalizeVendorName(instrumentParty);
  return left != null && left === normalizeVendorName(baseParty) ? 'consistent' : 'unknown';
}

/**
 * The instrument's own contract number against the cited document. Several
 * numbers can identify one contract (a statewide number and an agency number),
 * so a number the cited document states anywhere is consistent; only a number
 * the cited document neither states nor carries as its contract number conflicts.
 */
function contractNumberStatus(instrumentNumber: string | null, baseNumber: string | null,
  baseStated: ReadonlyMap<string, unknown>): IdentityStatus {
  if (!instrumentNumber) return 'unknown';
  if ([...baseStated.keys()].some((identifier) => sameIdentifier(identifier, instrumentNumber))) return 'consistent';
  if (!baseNumber) return 'unknown';
  return sameIdentifier(baseNumber, instrumentNumber) ? 'consistent' : 'conflict';
}

export function runCitedInstrumentRules(input: ProjectValidatorInput): ValidatorFindingResult[] {
  if (!isRuleEnabled(input.ruleStateByRuleId, CITED_INSTRUMENT_UNLINKED_RULE_ID)) return [];
  const pageTextByDocument = input.documentPageText;
  if (!pageTextByDocument || pageTextByDocument.size === 0) return [];

  const linked = new Set<string>();
  for (const relationship of input.documentRelationships) {
    const type = canonicalizeRelationshipType(relationship.relationship_type);
    if (type === 'amends' || type === 'supersedes' || type === 'duplicate_of') linked.add(relationship.source_document_id);
  }
  const recordById = new Map((input.precedenceFamilies ?? []).flatMap((family) => family.documents)
    .map((document) => [document.id, document] as const));
  const documentById = new Map(input.documents.map((document) => [document.id, document] as const));
  const authorityOf = (documentId: string) =>
    classifyContractualAuthority(recordById.get(documentId) ?? documentById.get(documentId) ?? {});
  const instruments = input.documents
    .filter((document) => authorityOf(document.id).dependent && !linked.has(document.id))
    .sort((left, right) => left.id.localeCompare(right.id, 'en-US'));
  if (instruments.length === 0) return [];
  const instrumentIds = new Set(instruments.map((document) => document.id));

  // A cited document must itself be able to carry authority: an email, a
  // proposal or a set of minutes that repeats the contract number is not the
  // instrument being amended.
  const baseIds = [...new Set([
    ...input.familyDocumentIds.contract,
    ...(input.truthCategoryDocumentIds.contract_identity ?? []),
  ])].filter((documentId) => !instrumentIds.has(documentId) && !linked.has(documentId)
    && authorityOf(documentId).binding)
    .sort((left, right) => left.localeCompare(right, 'en-US'));
  const statedByBase = new Map(baseIds.map((documentId) =>
    [documentId, statedIdentifiersFromNormalizedPages(normalizedBoundedPages(pageTextByDocument.get(documentId) ?? []))] as const));
  const knownIdentifiers = new Set<string>();
  for (const stated of statedByBase.values()) {
    for (const identifier of stated.keys()) {
      knownIdentifiers.add(identifier);
      if (knownIdentifiers.size >= MAX_KNOWN_IDENTIFIERS) break;
    }
    if (knownIdentifiers.size >= MAX_KNOWN_IDENTIFIERS) break;
  }

  const findings: ValidatorFindingResult[] = [];
  for (const instrument of instruments) {
    const pages = normalizedBoundedPages(pageTextByDocument.get(instrument.id) ?? []);
    if (pages.length === 0) continue;
    const instrumentParty = stringFact(input, instrument.id, CONTRACTOR_KEYS);
    const instrumentNumber = stringFact(input, instrument.id, CONTRACT_NUMBER_KEYS);
    const effectiveDate = stringFact(input, instrument.id, EFFECTIVE_DATE_KEYS);
    const effectiveDateEvidence = makeEvidenceInput({
      evidence_type: 'effective_date',
      source_document_id: instrument.id,
      field_name: CITED_EFFECTIVE_DATE_FIELD,
      field_value: effectiveDate ?? 'not stated',
      note: 'The instrument\'s effective date is not established by this finding.',
    });
    const citationsByIdentifier = collectCitedIdentifierMatches(pages, knownIdentifiers);
    let matchedAny = false;
    for (const identifier of [...citationsByIdentifier.keys()].sort()) {
      const citations = citationsByIdentifier.get(identifier) ?? [];
      if (citations.length === 0) continue;
      matchedAny = true;
      const targets = baseIds.filter((documentId) => statedByBase.get(documentId)?.has(identifier));
      const identityChecks = targets.map((documentId) => {
        const baseParty = stringFact(input, documentId, CONTRACTOR_KEYS);
        const baseNumber = stringFact(input, documentId, CONTRACT_NUMBER_KEYS);
        return {
          documentId,
          baseParty,
          baseNumber,
          party: partyStatus(instrumentParty, baseParty),
          contract: contractNumberStatus(instrumentNumber, baseNumber, statedByBase.get(documentId)!),
        };
      });
      const tie = targets.length > 1;
      const partyConflict = identityChecks.some((check) => check.party === 'conflict');
      const contractConflict = identityChecks.some((check) => check.contract === 'conflict');
      findings.push(makeFinding({
        projectId: input.project.id,
        ruleId: CITED_INSTRUMENT_UNLINKED_RULE_ID,
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'document',
        subjectId: `${input.project.id}:instrument:${instrument.id}:cites:${identifier}`,
        field: 'document_relationship',
        expected: `the instrument linked to the document that states ${identifier}`,
        actual: tie
          ? `not linked; ${targets.length} documents state ${identifier}`
          : partyConflict ? 'not linked; contractor differs from the cited document'
            : contractConflict ? 'not linked; contract number differs from the cited document' : 'not linked',
        actionEligible: true,
        decisionEligible: false,
        evidence: [
          ...citations.map((citation) => makeEvidenceInput({
            evidence_type: 'document_reference',
            source_document_id: instrument.id,
            source_page: citation.page,
            field_name: CITED_IDENTIFIER_FIELD,
            field_value: citation.excerpt,
            note: `Cites ${identifier}.`,
          })),
          ...targets.slice(0, 3).map((documentId) => makeEvidenceInput({
            evidence_type: 'document_reference',
            source_document_id: documentId,
            source_page: statedByBase.get(documentId)!.get(identifier)!.page,
            field_name: CITED_TARGET_FIELD,
            field_value: statedByBase.get(documentId)!.get(identifier)!.text,
            note: `States ${identifier} as its own identifier.`,
          })),
          ...identityChecks.slice(0, 2).map((check) => makeEvidenceInput({
            evidence_type: 'party_check',
            source_document_id: check.documentId,
            field_name: CITED_PARTY_FIELD,
            field_value: `${check.party}: ${instrumentParty ?? 'not stated'} / ${check.baseParty ?? 'not stated'}`,
            note: 'Contractor named by the instrument and by the cited document.',
          })),
          ...identityChecks.filter((check) => check.contract !== 'unknown').slice(0, 2).map((check) => makeEvidenceInput({
            evidence_type: 'party_check',
            source_document_id: check.documentId,
            field_name: CITED_CONTRACT_NUMBER_FIELD,
            field_value: `${check.contract}: ${instrumentNumber ?? 'not stated'} / ${check.baseNumber ?? 'not stated'}`,
            note: 'Contract number stated by the instrument and by the cited document.',
          })),
          effectiveDateEvidence,
        ].slice(0, MAX_EVIDENCE_LOCATIONS),
      }));
    }
    if (matchedAny) continue;

    // The instrument names the contract it modifies, but no binding project
    // document states that identifier: the relationship stays unresolved and
    // the operator is told what is missing.
    const cited = statedIdentifiersFromNormalizedPages(pages);
    if (cited.size === 0) continue;
    const identifiers = [...cited.keys()].sort().slice(0, 3);
    findings.push(makeFinding({
      projectId: input.project.id,
      ruleId: CITED_INSTRUMENT_UNLINKED_RULE_ID,
      category: CATEGORY,
      severity: 'warning',
      subjectType: 'document',
      subjectId: `${input.project.id}:instrument:${instrument.id}:cites-unresolved`,
      field: 'document_relationship',
      expected: `a project document that states ${identifiers.join(', ')}`,
      actual: 'not linked; no project document states the cited identifier',
      actionEligible: true,
      decisionEligible: false,
      evidence: [
        ...identifiers.map((identifier) => makeEvidenceInput({
          evidence_type: 'document_reference',
          source_document_id: instrument.id,
          source_page: cited.get(identifier)!.page,
          field_name: CITED_IDENTIFIER_FIELD,
          field_value: cited.get(identifier)!.text,
          note: `Cites ${identifier}; no project document states it as its own identifier.`,
        })),
        effectiveDateEvidence,
      ],
    }));
  }
  return findings;
}
