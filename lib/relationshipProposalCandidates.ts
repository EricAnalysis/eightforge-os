import { createHash } from 'node:crypto';

import { canonicalizeRelationshipType } from '@/lib/documentPrecedence';
import { classifyContractualAuthority, type ContractualAuthority } from '@/lib/contracts/instrumentAuthority';
import { amendmentNumberFromIdentity } from '@/lib/validator/amendmentReferences';

/**
 * Deterministic V1 relationship-proposal candidates (P3.2): `amends` only.
 *
 * Input is an open SOURCES_REFERENCED_AMENDMENT_MISSING finding: project
 * documents reference Amendment No. N, yet no amendment-classified document
 * carries N. If exactly ONE project document identifies itself as Amendment
 * No. N (title, else file name) and is not yet an amending document, and the
 * contract family has a governing contract, the candidate is
 * "that document amends the governing contract". Zero or several candidates,
 * or no governing contract, propose nothing: this never guesses.
 *
 * Pure and read-only. A candidate is a proposal, never a relationship: only
 * the operator's link_relationship action creates one.
 */

export const REFERENCED_AMENDMENT_RULE_ID = 'SOURCES_REFERENCED_AMENDMENT_MISSING';
/** FRI V1-12 (lib/validator/rulePacks/documentReferences.ts runCitedInstrumentRules). */
export const CITED_INSTRUMENT_RULE_ID = 'SOURCES_CITED_INSTRUMENT_UNLINKED';
export const RELATIONSHIP_PROPOSAL_KIND = 'referenced_amendment_link' as const;
export const RELATIONSHIP_PROPOSER = 'deterministic_b7_candidate' as const;
const MAX_EVIDENCE = 10;

export type ProposalDocument = Readonly<{
  id: string; title: string | null; name: string | null;
  /**
   * The document's contractual authority, classified by the caller from the
   * full precedence record (lib/contracts/instrumentAuthority.ts). Absent: the
   * title and file name alone. Not part of the snapshot digest.
   */
  authority?: ContractualAuthority;
}>;

const authorityOf = (document: ProposalDocument | undefined): ContractualAuthority =>
  document?.authority ?? classifyContractualAuthority(document ?? {});
export type ProposalRelationship = Readonly<{ source_document_id: string; target_document_id: string; relationship_type: string }>;
export type ProposalFamily = Readonly<{ family: string; governing_document_id: string | null }>;
export type ReferencedAmendmentFinding = Readonly<{
  checkKey: string;
  subjectId: string;
  evidence: readonly Readonly<{ documentId: string | null; page: number | null; matchedText: string | null; fieldName?: string | null }>[];
}>;

export type RelationshipProposalEvidence = Readonly<{ documentId: string; page: number | null; matchedText: string }>;

export type RelationshipProposalCandidate = Readonly<{
  sourceDocumentId: string;
  targetDocumentId: string;
  relationshipType: 'amends';
  proposalKind: typeof RELATIONSHIP_PROPOSAL_KIND;
  proposer: typeof RELATIONSHIP_PROPOSER;
  anchorCheckKey: string;
  /** The amendment number the source identifies itself with; null for a cited-instrument proposal. */
  amendmentNumber: number | null;
  evidence: readonly RelationshipProposalEvidence[];
  rationale: string;
}>;

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function amendmentNumberFromSubject(subjectId: string): number | null {
  const match = /:amendment:(\d{1,3})$/u.exec(subjectId);
  return match ? Number(match[1]) : null;
}

/** Digest of the precedence state a proposal was computed against. */
export function precedenceSnapshotDigest(input: Readonly<{
  documents: readonly ProposalDocument[];
  relationships: readonly ProposalRelationship[];
  families: readonly ProposalFamily[];
}>): string {
  return sha256([
    [...input.documents].map((document) => [document.id, document.title ?? null, document.name ?? null]).sort(),
    [...input.relationships].map((relationship) => [relationship.source_document_id, relationship.target_document_id,
      canonicalizeRelationshipType(relationship.relationship_type)]).sort(),
    [...input.families].map((family) => [family.family, family.governing_document_id]).sort(),
  ]);
}

/** The stable identity of a proposal: same evidence, same state, same proposal. */
export function relationshipProposalDigest(projectId: string, candidate: RelationshipProposalCandidate,
  snapshotDigest: string): string {
  return sha256(['relationship_proposal_v1', projectId, candidate.proposalKind, candidate.sourceDocumentId,
    candidate.targetDocumentId, candidate.relationshipType, candidate.amendmentNumber, candidate.anchorCheckKey,
    candidate.evidence.map((entry) => [entry.documentId, entry.page, entry.matchedText]), snapshotDigest]);
}

export function referencedAmendmentCandidates(input: Readonly<{
  documents: readonly ProposalDocument[];
  relationships: readonly ProposalRelationship[];
  families: readonly ProposalFamily[];
  findings: readonly ReferencedAmendmentFinding[];
}>): RelationshipProposalCandidate[] {
  const governingContractId = input.families.find((family) => family.family === 'contract')?.governing_document_id ?? null;
  if (!governingContractId) return [];
  const amendingIds = new Set<string>();
  const excludedIds = new Set<string>([governingContractId]);
  for (const relationship of input.relationships) {
    const type = canonicalizeRelationshipType(relationship.relationship_type);
    if (type === 'amends') amendingIds.add(relationship.source_document_id);
    if (type === 'duplicate_of' || type === 'supersedes') excludedIds.add(relationship.source_document_id);
  }
  const titleById = new Map(input.documents.map((document) => [document.id, document.title ?? document.name ?? 'document']));

  const seen = new Set<string>();
  const candidates: RelationshipProposalCandidate[] = [];
  for (const finding of [...input.findings].sort((left, right) => left.checkKey.localeCompare(right.checkKey))) {
    const number = amendmentNumberFromSubject(finding.subjectId);
    if (number == null) continue;
    // Correspondence, drafts and authorization records naming the amendment are not the amendment.
    const matches = input.documents.filter((document) => !excludedIds.has(document.id) && !amendingIds.has(document.id)
      && amendmentNumberFromIdentity(document.title, document.name) === number
      && authorityOf(document).binding);
    if (matches.length !== 1) continue;
    const source = matches[0]!;
    const key = `${source.id}->${governingContractId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const evidence = finding.evidence.flatMap((entry) => entry.documentId && entry.matchedText
      ? [{ documentId: entry.documentId, page: entry.page, matchedText: entry.matchedText.slice(0, 300) }] : [])
      .slice(0, MAX_EVIDENCE);
    if (evidence.length === 0) continue;
    const citingDocuments = new Set(evidence.map((entry) => entry.documentId)).size;
    candidates.push({
      sourceDocumentId: source.id,
      targetDocumentId: governingContractId,
      relationshipType: 'amends',
      proposalKind: RELATIONSHIP_PROPOSAL_KIND,
      proposer: RELATIONSHIP_PROPOSER,
      anchorCheckKey: finding.checkKey,
      amendmentNumber: number,
      evidence,
      rationale: `"${titleById.get(source.id)}" identifies itself as Amendment No. ${number}, and ${evidence.length} cited page${evidence.length === 1 ? '' : 's'} in ${citingDocuments} document${citingDocuments === 1 ? '' : 's'} reference Amendment No. ${number}. It is not linked to the governing contract "${titleById.get(governingContractId)}". Confirm only if it amends that contract.`.slice(0, 1000),
    });
  }
  return candidates;
}

/**
 * FRI V1-12: proposals from open SOURCES_CITED_INSTRUMENT_UNLINKED findings.
 * The finding's evidence names the instrument (`cited_identifier` pages), the
 * document stating the identifier (`cited_instrument_target`), party
 * consistency and the instrument's effective date as stated. A candidate needs
 * exactly one target, no recorded party conflict, and an instrument that is not
 * already amending, superseded or a duplicate. A tie or a conflict proposes
 * nothing: the finding stays open for the operator. The target need not be the
 * governing contract and is never made governing; an identifier match is
 * evidence for the operator, not authority.
 */
export function citedInstrumentCandidates(input: Readonly<{
  documents: readonly ProposalDocument[];
  relationships: readonly ProposalRelationship[];
  findings: readonly ReferencedAmendmentFinding[];
}>): RelationshipProposalCandidate[] {
  const excludedIds = new Set<string>();
  for (const relationship of input.relationships) {
    const type = canonicalizeRelationshipType(relationship.relationship_type);
    if (type === 'amends' || type === 'duplicate_of' || type === 'supersedes') excludedIds.add(relationship.source_document_id);
  }
  const titleById = new Map(input.documents.map((document) => [document.id, document.title ?? document.name ?? 'document']));
  const seen = new Set<string>();
  const candidates: RelationshipProposalCandidate[] = [];
  for (const finding of [...input.findings].sort((left, right) => left.checkKey.localeCompare(right.checkKey))) {
    const field = (name: string) => finding.evidence.filter((entry) => entry.fieldName === name && entry.documentId);
    const citations = field('cited_identifier');
    const targets = [...new Set(field('cited_instrument_target').map((entry) => entry.documentId!))];
    const sources = [...new Set(citations.map((entry) => entry.documentId!))];
    if (sources.length !== 1 || targets.length !== 1) continue;
    const source = sources[0]!;
    const target = targets[0]!;
    if (source === target || excludedIds.has(source) || !titleById.has(source) || !titleById.has(target)) continue;
    const party = field('party_consistency')[0]?.matchedText ?? 'unknown: not stated / not stated';
    if (party.startsWith('conflict')) continue;
    // Contract identity: a contract number the cited document neither states nor carries proposes nothing.
    if (field('contract_number_consistency').some((entry) => entry.matchedText?.startsWith('conflict'))) continue;
    const documentById = new Map(input.documents.map((document) => [document.id, document] as const));
    if (!authorityOf(documentById.get(source)).dependent || !authorityOf(documentById.get(target)).binding) continue;
    const key = `${source}->${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const identifier = /:cites:(.+)$/u.exec(finding.subjectId)?.[1] ?? 'the cited identifier';
    const effectiveDate = field('instrument_effective_date')[0]?.matchedText ?? 'not stated';
    const evidence = [...citations, ...field('cited_instrument_target')].flatMap((entry) => entry.matchedText
      ? [{ documentId: entry.documentId!, page: entry.page, matchedText: entry.matchedText.slice(0, 300) }] : [])
      .slice(0, MAX_EVIDENCE);
    if (evidence.length < 2) continue;
    const partyText = party.startsWith('consistent')
      ? 'Both name the same contractor.'
      : 'The contractor is not stated on both documents; confirm the parties.';
    candidates.push({
      sourceDocumentId: source,
      targetDocumentId: target,
      relationshipType: 'amends',
      proposalKind: RELATIONSHIP_PROPOSAL_KIND,
      proposer: RELATIONSHIP_PROPOSER,
      anchorCheckKey: finding.checkKey,
      amendmentNumber: null,
      evidence,
      rationale: `"${titleById.get(source)}" cites ${identifier}, which "${titleById.get(target)}" states as its own identifier. ${partyText} Effective date: ${effectiveDate === 'not stated' ? 'not stated; confirm it before the instrument applies' : effectiveDate}. Confirm only if it amends that document. Linking does not make either document governing.`.slice(0, 1000),
    });
  }
  return candidates;
}
