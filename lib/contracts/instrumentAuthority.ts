/**
 * What kind of contractual authority a project document can carry, read from
 * its own identity (title, file name, document type, authority status).
 *
 * A document that states a new amount, rate or contract reference does not by
 * that fact change a binding instrument. This classifier separates:
 *
 * - dependent binding instruments (`amendment`, `change_order`,
 *   `memorandum_of_understanding`): may change the contract they modify, but
 *   only after the existing relationship review links them (`amends`), their
 *   contractor and contract identity agree with that contract, and they are in
 *   effect (lib/contracts/contractCeilingApplicability.ts);
 * - `correspondence` (email, letter, forwarded or replied message): supporting
 *   evidence or a proposal; it never establishes authority, even when linked;
 * - `proposal` (proposed, draft, unsigned, unexecuted, redline, change
 *   request): not yet an instrument;
 * - `authorization_record` (board or council minutes, agendas, resolutions):
 *   records that a body considered or authorized a change. The instrument that
 *   carries the change is the executed amendment or change order; draft or
 *   unapproved records (`approved: false`) authorize nothing.
 *
 * Stages of a contractual change, as the shared resolvers already express
 * them: proposed (a relationship proposal or a non-binding class), reviewed
 * (an operator-confirmed `amends` link), authorized (a binding class whose
 * contractor and contract identity are verified), effective (its effective
 * date is on or before the date in question). Nothing here skips a stage.
 *
 * Deterministic, title-level only. An operator who ranks a document in
 * Document precedence (`operator_override_precedence`) orders eligible binding
 * candidates within their family; ranking never turns correspondence, proposals,
 * drafts, or authorization records into binding instruments.
 */

export type ContractualAuthorityClass =
  | 'amendment'
  | 'change_order'
  | 'memorandum_of_understanding'
  | 'correspondence'
  | 'proposal'
  | 'authorization_record'
  | 'unclassified';

export type ContractualAuthorityDocument = Readonly<{
  title?: string | null;
  name?: string | null;
  document_type?: string | null;
  authority_status?: string | null;
  operator_override_precedence?: boolean | null;
}>;

export type ContractualAuthority = Readonly<{
  authorityClass: ContractualAuthorityClass;
  /** May carry contractual authority once linked, identity-verified and effective. */
  binding: boolean;
  /** Modifies another instrument rather than standing as the base contract. */
  dependent: boolean;
  /** For an authorization record: false when stated as draft or unapproved; null when not stated. */
  approved: boolean | null;
  /** The identity text that decided the class, for citation. */
  signal: string | null;
}>;

const CORRESPONDENCE_TYPES = new Set(['email', 'e mail', 'correspondence', 'letter']);
const CORRESPONDENCE_FILE_RE = /\.(?:eml|msg)$/i;
const MAX_IDENTITY_FIELD_CHARS = 512;
/** Message subjects as stored in a title ("RE: …", "Fw: …"). */
const MESSAGE_SUBJECT_RE = /^\s*(?:re|fw|fwd)\s*:(?:\s*(?:re|fw|fwd)\s*:)*\s*/i;
/** The same subject saved as a file name, where the colon becomes an underscore ("RE_ …", "Fw_ …"). */
const MESSAGE_FILE_SUBJECT_RE = /^\s*(?:re|fw|fwd)_(?:\s*(?:re|fw|fwd)_)*\s*/i;
/** Named as a message, not merely about one ("Email Hosting Services Agreement" is an agreement). */
const CORRESPONDENCE_RE = /\b(?:correspondence|e-?mail\s+(?:chain|thread|message|from|to|re)|cover\s+letter|transmittal\s+letter)\b/i;
const AUTHORIZATION_RE = /\b(?:minutes|agenda|board\s+(?:action|resolution|approval)|council\s+(?:action|resolution)|commission\s+(?:action|meeting)|resolution\s+(?:no\.?|number|#)\s*\S+)\b/i;
const UNAPPROVED_RE = /\b(?:draft|unapproved|not\s+approved|proposed|pending\s+approval)\b/i;
const APPROVED_RE = /\b(?:approved|adopted)\b/i;
const PROPOSAL_RE = /\b(?:proposed|draft|redlined?|unsigned|unexecuted|not\s+executed|for\s+(?:review|discussion|comment)|change\s+(?:order\s+)?request|(?:potential|pending)\s+change\s+order|(?<!request\s+for\s+)proposal)\b/i;
const CHANGE_ORDER_RE = /\bchange\s*order\b/i;
const MOU_RE = /\b(?:memorandum\s+of\s+(?:understanding|agreement)|mou|moa)\b/i;
const AMENDMENT_RE = /\b(?:amendment|addendum|modification|supplemental\s+agreement)\b/i;

function identityText(document: ContractualAuthorityDocument): string {
  const title = (document.title ?? '').slice(0, MAX_IDENTITY_FIELD_CHARS);
  const name = (document.name ?? '').slice(0, MAX_IDENTITY_FIELD_CHARS).replace(/\.[a-z0-9]{2,5}$/i, '');
  return [title, name]
    .join(' ')
    .replace(/[_]+/g, ' ')
    .replace(/(?<=[a-z])(?=[A-Z])/g, ' ');
}

function normalizedType(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function result(authorityClass: ContractualAuthorityClass, signal: string | null,
  approved: boolean | null = null): ContractualAuthority {
  const binding = authorityClass === 'amendment' || authorityClass === 'change_order'
    || authorityClass === 'memorandum_of_understanding' || authorityClass === 'unclassified';
  return {
    authorityClass,
    binding,
    dependent: binding && authorityClass !== 'unclassified',
    approved,
    signal,
  };
}

export function classifyContractualAuthority(document: ContractualAuthorityDocument): ContractualAuthority {
  const text = identityText(document);
  const type = normalizedType((document.document_type ?? '').slice(0, MAX_IDENTITY_FIELD_CHARS));
  const boundedTitle = (document.title ?? '').slice(0, MAX_IDENTITY_FIELD_CHARS);
  const boundedName = (document.name ?? '').slice(0, MAX_IDENTITY_FIELD_CHARS);

  if (CORRESPONDENCE_TYPES.has(type)) return result('correspondence', `document type ${type}`);
  if (CORRESPONDENCE_FILE_RE.test(document.name?.slice(-4) ?? '')) return result('correspondence', boundedName || null);
  const subject = MESSAGE_SUBJECT_RE.exec(boundedTitle) ?? MESSAGE_FILE_SUBJECT_RE.exec(boundedName);
  if (subject) return result('correspondence', subject[0].trim());
  const mail = CORRESPONDENCE_RE.exec(text);
  if (mail) return result('correspondence', mail[0]);

  if (normalizedType(document.authority_status) === 'draft') return result('proposal', 'authority status draft');

  const authorization = AUTHORIZATION_RE.exec(text) ?? AUTHORIZATION_RE.exec(type);
  if (authorization) {
    const unapproved = UNAPPROVED_RE.exec(text);
    return result('authorization_record', authorization[0],
      unapproved ? false : APPROVED_RE.test(text) ? true : null);
  }
  const proposal = PROPOSAL_RE.exec(text) ?? PROPOSAL_RE.exec(type);
  if (proposal) return result('proposal', proposal[0]);

  const changeOrder = CHANGE_ORDER_RE.exec(text) ?? CHANGE_ORDER_RE.exec(type);
  if (changeOrder) return result('change_order', changeOrder[0]);
  const mou = MOU_RE.exec(text) ?? MOU_RE.exec(type);
  if (mou) return result('memorandum_of_understanding', mou[0]);
  const amendment = AMENDMENT_RE.exec(text) ?? AMENDMENT_RE.exec(type);
  if (amendment) return result('amendment', amendment[0]);
  return result('unclassified', null);
}

/** Eligibility to supply original pricing when the governing relationship is established. */
export function canSupplyStandaloneContractPricing(document: ContractualAuthorityDocument): boolean {
  const authority = classifyContractualAuthority(document);
  return authority.binding && !authority.dependent;
}

export function contractualAuthorityLabel(authority: ContractualAuthority): string {
  switch (authority.authorityClass) {
    case 'amendment': return 'amendment';
    case 'change_order': return 'change order';
    case 'memorandum_of_understanding': return 'memorandum of understanding';
    case 'correspondence': return 'correspondence';
    case 'proposal': return 'proposed or unexecuted instrument';
    case 'authorization_record':
      return authority.approved === false ? 'draft or unapproved authorization record' : 'authorization record';
    default: return 'document';
  }
}
