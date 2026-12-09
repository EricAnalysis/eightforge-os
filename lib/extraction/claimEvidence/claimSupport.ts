import {
  collectValueNeedles,
  evidenceHaystack,
  hasInspectableValue,
  wholeValueOccurrences,
} from '@/lib/extraction/evidenceValueMatch';
import type { EvidenceObject, ExtractionGap } from '@/lib/extraction/types';

/**
 * Claim-evidence support (recovered from the preserved Gate 3 claim-proof work,
 * `claimEvidence/invoiceClaimSpans.ts` and `evidenceValueMatch.ts`, adapted to
 * the evidence objects main's pipeline anchors facts to; no SQL replay).
 *
 * Extraction alone does not establish truth. For one claimed field value this
 * separates:
 *   - evidence that names the value as a whole token, in the claimed document,
 *     in the claimed role (supported);
 *   - evidence that merely contains the number or text, in another document,
 *     another sign, another token or another role (rejected, with a reason);
 *   - no evidence at all (a diagnostic saying why).
 *
 * Nothing here produces, changes or promotes a value. A rejected match is
 * simply not attached as evidence, so the field stays visibly unanchored for
 * operator review through the existing missing-citation path.
 */

/** Why a field carries no supporting evidence; one code per operator-facing explanation. */
export type ClaimEvidenceDiagnostic =
  | 'source_document_unavailable'
  | 'source_page_unreadable'
  | 'field_not_explicitly_present'
  | 'evidence_ambiguous_or_contradictory'
  | 'source_identity_mismatch'
  | 'evidence_semantically_insufficient';

export type ClaimEvidenceRejectionReason =
  /** The evidence carries another document's identity. */
  | 'source_identity_mismatch'
  /** The document defines this evidence id twice with different content. */
  | 'ambiguous_evidence_id'
  /** The value is stated as a contractual ceiling / not-to-exceed amount. */
  | 'contract_ceiling_context'
  /** The value is stated as an invoice total or amount due. */
  | 'invoice_amount_context'
  /** The value is stated as another quantity: tax, retainage, credit, payment, rate, quantity, wage, subtotal. */
  | 'other_amount_family'
  /** The value stands with no label that names the claimed role. */
  | 'role_unproven'
  /** The value is stated as the billed party (bill to, client, customer, owner). */
  | 'billed_party_role'
  /** The value is stated as the issuer (vendor, contractor, payee, checks payable to). */
  | 'vendor_role'
  /** The value is stated as a date of another role (bid, letting, award, ...). */
  | 'other_date_role'
  | 'conditional_date'
  | 'cited_value_not_stated'
  | 'cited_evidence_unavailable'
  | 'contradictory_value';

export type ClaimEvidenceRejection = Readonly<{
  evidence_id: string;
  reason: ClaimEvidenceRejectionReason;
  page?: number;
}>;

/** Label families an amount can be stated under (recovered from INVOICE_AMOUNT_LABELS). */
export type AmountLabelFamily =
  | 'contract_ceiling'
  | 'invoice_amount_due'
  | 'invoice_total'
  | 'invoice_subtotal'
  | 'approved_amount'
  | 'other_amount';

const AMOUNT_LABEL_FAMILIES: ReadonlyArray<{ family: AmountLabelFamily; source: string }> = [
  {
    family: 'contract_ceiling',
    source: String.raw`not[\s-]+to[\s-]+exceed(?:\s+(?:amount|value|sum|price))?|n\.?t\.?e\.?(?:\s+amount)?|shall\s+not\s+exceed|maximum(?:\s+(?:contract\s+)?(?:amount|value|sum|price|compensation))?|(?:contract\s+)?ceiling(?:\s+amount)?|cap(?:ped)?\s+(?:of|at)|contract\s+(?:sum|amount|price|value|total|limit)|original\s+contract(?:\s+(?:sum|amount|price|value))?`,
  },
  {
    family: 'invoice_amount_due',
    source: String.raw`(?:current\s+|total\s+)?(?:amount|payment|balance|total)\s+due(?:\s+this\s+(?:invoice|period))?|(?:please\s+)?remit(?:tance(?:\s+amount)?)?`,
  },
  {
    family: 'invoice_total',
    source: String.raw`invoice\s+total|total\s+this\s+invoice|grand\s+total|total\s+amount|billed\s+total|total\s+billed|amount\s+billed|total`,
  },
  { family: 'invoice_subtotal', source: String.raw`sub[\s-]?total` },
  {
    family: 'approved_amount',
    source: String.raw`(?:amount\s+)?(?:approved|recommended)(?:\s+(?:amount|for\s+payment))?`,
  },
  {
    family: 'other_amount',
    source: String.raw`tax(?:es)?|retainage|retention|adjustments?|credits?|discount|previous(?:ly\s+(?:billed|paid))?|prior(?:\s+payments?)?|paid(?:\s+to\s+date)?|payments?(?:\s+(?:received|to\s+date|applied))?|line\s+total|page\s+total|extended(?:\s+(?:amount|cost|price))?|unit\s+(?:price|cost|rate)|(?:hourly\s+)?rate|qty|quantity|(?:prevailing\s+|hourly\s+)?wages?|fringe(?:\s+benefits?)?`,
  },
];

/** A word directly before a family label that makes it a different quantity (recovered INVOICE_AMOUNT_EXCLUDED_PREFIXES). */
const AMOUNT_EXCLUDED_PREFIXES: ReadonlySet<string> = new Set([
  'line', 'page', 'extended', 'unit', 'qty', 'quantity', 'sub', 'previous', 'prior', 'past', 'cumulative',
  'tax', 'taxes', 'retainage', 'retention', 'adjustment', 'adjustments', 'credit', 'credits', 'discount',
  'payment', 'payments', 'paid',
]);
/** Prefixes that turn an invoice total label into a contract figure ("contract total", "original total"). */
const CONTRACT_PREFIXES: ReadonlySet<string> = new Set(['contract', 'original']);

const FAMILY_TAIL_RES = AMOUNT_LABEL_FAMILIES.map(({ family, source }) => ({
  family,
  re: new RegExp(String.raw`(?<![A-Za-z])(?:${source})$`, 'i'),
}));

/** Characters allowed between a label and the value it states. */
const LABEL_GAP_RE = /[\s:=#$.|\-–—_*]*$/;

/**
 * The amount family named by the label that directly precedes `at` in
 * `haystack` (only separators between them). When the value opens its line,
 * the label may stand at the end of the line directly above ("Invoice Total"
 * then "$1,000.00"), else it is `fallbackLabel`. Null when no family label
 * stands there.
 */
export function amountLabelFamilyBefore(
  haystack: string,
  at: number,
  fallbackLabel?: string | null,
): AmountLabelFamily | null {
  const lineStart = haystack.lastIndexOf('\n', at - 1) + 1;
  const prefix = haystack.slice(Math.max(lineStart, at - 96), at).replace(LABEL_GAP_RE, '');
  if (/[A-Za-z]/.test(prefix)) return amountFamilyOfLabelTail(prefix);
  if (!prefix && lineStart > 0) {
    // Only separators before the value on its line: a label closing the line
    // directly above names it ("Invoice Total" / "$1,000.00").
    const previousStart = haystack.lastIndexOf('\n', lineStart - 2) + 1;
    const previous = haystack
      .slice(Math.max(previousStart, lineStart - 1 - 96), lineStart - 1)
      .replace(LABEL_GAP_RE, '');
    const family = previous ? amountFamilyOfLabelTail(previous) : null;
    if (family) return family;
  }
  return fallbackLabel ? amountFamilyOfLabelTail(fallbackLabel.replace(LABEL_GAP_RE, '')) : null;
}

/** The amount family named at the very end of `prefix`, gap characters already stripped. */
function amountFamilyOfLabelTail(prefix: string): AmountLabelFamily | null {
  if (!prefix) return null;
  let best: { family: AmountLabelFamily; length: number } | null = null;
  for (const { family, re } of FAMILY_TAIL_RES) {
    const match = re.exec(prefix);
    if (match && (!best || match[0].length > best.length)) best = { family, length: match[0].length };
  }
  if (!best) return null;
  if (best.family === 'invoice_total' || best.family === 'invoice_amount_due' || best.family === 'invoice_subtotal') {
    const before = prefix.slice(0, prefix.length - best.length).trimEnd();
    const word = /([A-Za-z]+)$/.exec(before)?.[1]?.toLowerCase();
    if (word && CONTRACT_PREFIXES.has(word)) return 'contract_ceiling';
    if (word && AMOUNT_EXCLUDED_PREFIXES.has(word) && !(word === 'sub' && best.family === 'invoice_subtotal')) {
      return 'other_amount';
    }
  }
  return best.family;
}

export type ClaimContext = Readonly<{
  evidence: EvidenceObject;
  /** `evidenceHaystack(evidence)`; `at` and `needle` index into it. */
  haystack: string;
  at: number;
  needle: string;
  value: unknown;
}>;

/** A role test: returns why this occurrence states the value in another role, or null. */
export type ClaimContextTest = (context: ClaimContext) => ClaimEvidenceRejectionReason | null;

export type ClaimRole = Readonly<{
  /** Pipeline fact key the role belongs to. */
  key: string;
  /** Recheck explicitly supplied anchors for direct claims in this role. */
  verifyExplicit?: boolean;
  /**
   * For amount claims: the label families that state this role. An amount
   * stated under any other family, or under none, does not support the claim.
   */
  amountFamilies?: readonly AmountLabelFamily[];
  /**
   * Whether an amount standing under no family label may support the claim.
   * False for invoice amounts (an invoice states its total under a label);
   * true where the label vocabulary belongs to another module (the contract
   * ceiling language in normalizeNode / contractCeiling), so only an explicit
   * conflicting label rejects.
   */
  allowUnlabeledAmount?: boolean;
  /** Further role tests (party roles, date roles) composed by the caller. */
  contextTests?: readonly ClaimContextTest[];
  /** Find contradictory source statements when a supported candidate has been identified. */
  contradictions?: (value: unknown, evidence: readonly EvidenceObject[], supported: readonly EvidenceObject[]) => EvidenceObject[];
}>;

const INVOICE_TOTAL_FAMILIES: readonly AmountLabelFamily[] = ['invoice_total', 'invoice_amount_due'];

/**
 * The amount role of a pipeline fact, by document family and key. Facts with
 * no amount role return a role with no families (identity and whole-token
 * checks still apply).
 */
export function amountClaimRole(family: string, key: string): ClaimRole {
  if (family === 'invoice' && (key === 'billed_amount' || key === 'total_amount')) {
    return { key, amountFamilies: INVOICE_TOTAL_FAMILIES };
  }
  if (family === 'invoice' && key === 'subtotal_amount') return { key, amountFamilies: ['invoice_subtotal'] };
  if (family === 'payment_recommendation' && key === 'approved_amount') {
    return { key, amountFamilies: ['approved_amount', 'invoice_total', 'invoice_amount_due'], allowUnlabeledAmount: true };
  }
  if (key === 'contract_ceiling') return { key, amountFamilies: ['contract_ceiling'], allowUnlabeledAmount: true };
  return { key };
}

function amountRejection(
  found: AmountLabelFamily | null,
  allowed: readonly AmountLabelFamily[],
  allowUnlabeled: boolean,
): ClaimEvidenceRejectionReason | null {
  if (found && allowed.includes(found)) return null;
  if (!found && allowUnlabeled) return null;
  if (found === 'contract_ceiling') return 'contract_ceiling_context';
  if (found === 'invoice_total' || found === 'invoice_amount_due' || found === 'approved_amount') return 'invoice_amount_context';
  if (found) return 'other_amount_family';
  return 'role_unproven';
}

/** The label a value opening its evidence text stands under: the field label, else its nearest column header. */
function evidenceLabel(item: EvidenceObject): string | null {
  if (item.location.label) return item.location.label;
  const headers = item.location.header_context;
  return Array.isArray(headers) && headers.length > 0 ? headers[headers.length - 1] ?? null : null;
}

const AMOUNT_TOKEN_RE = /\(?-?\$?[ \t]?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\)?|\(?-?\$?[ \t]?\d+(?:\.\d{1,2})?\)?/g;

function parseAmountToken(token: string): number | null {
  const negative = token.includes('-') || (token.startsWith('(') && token.endsWith(')'));
  const digits = token.replace(/[^0-9.]/g, '');
  if (!digits) return null;
  const amount = Number(digits);
  if (!Number.isFinite(amount)) return null;
  return negative ? -amount : amount;
}

/** Every amount the document states directly under a label of one of `families`. */
export function labeledAmounts(
  evidence: readonly EvidenceObject[],
  families: readonly AmountLabelFamily[],
): Array<{ evidence: EvidenceObject; family: AmountLabelFamily; amount: number }> {
  const out: Array<{ evidence: EvidenceObject; family: AmountLabelFamily; amount: number }> = [];
  for (const item of evidence) {
    const haystack = evidenceHaystack(item);
    AMOUNT_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = AMOUNT_TOKEN_RE.exec(haystack)) !== null) {
      // Only money-shaped figures ("$1,200", "1,200", "1200.00"); a bare count ("Total 3") is not an amount.
      if (!/\$|,\d{3}|\.\d{2}\)?$/.test(match[0])) continue;
      const family = amountLabelFamilyBefore(haystack, match.index, evidenceLabel(item));
      if (!family || !families.includes(family)) continue;
      const amount = parseAmountToken(match[0]);
      if (amount != null) out.push({ evidence: item, family, amount });
    }
  }
  return out;
}

export type ValueEvidenceAssessment = Readonly<{
  supported: EvidenceObject[];
  rejections: ClaimEvidenceRejection[];
  diagnostic: ClaimEvidenceDiagnostic | null;
}>;

const UNREADABLE_SOURCE_GAPS: ReadonlySet<string> = new Set(['missing_text', 'missing_pdf_text_layer']);

function sameContent(left: EvidenceObject, right: EvidenceObject): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Finds evidence that supports `value` as the claimed field of `documentId`.
 *
 * Evidence supports the claim only when it belongs to the document, its id is
 * unambiguous there, it states the value as a whole token (sign, token, date
 * component and ordinal rules of `wholeValueOccurrences`), and at least one
 * occurrence stands in the claimed role. For amounts, a document that states
 * the claimed role with a different amount elsewhere is contradictory and no
 * evidence is attached.
 */
export function assessValueEvidence(params: Readonly<{
  documentId: string;
  value: unknown;
  evidence: readonly EvidenceObject[];
  role: ClaimRole;
  gaps?: readonly ExtractionGap[];
  max?: number;
  /** Evaluate all source evidence, but keep validated explicit citations first. */
  preferredRefs?: readonly string[];
}>): ValueEvidenceAssessment {
  const max = params.max ?? 8;
  const rejections: ClaimEvidenceRejection[] = [];
  if (params.evidence.length === 0) {
    const unreadable = (params.gaps ?? []).some((gap) => UNREADABLE_SOURCE_GAPS.has(gap.category));
    return { supported: [], rejections, diagnostic: unreadable ? 'source_page_unreadable' : 'source_document_unavailable' };
  }
  if (typeof params.value === 'boolean' || !hasInspectableValue(params.value)) {
    return { supported: [], rejections, diagnostic: 'field_not_explicitly_present' };
  }
  const needles = collectValueNeedles(params.value);
  if (needles.length === 0) return { supported: [], rejections, diagnostic: 'field_not_explicitly_present' };
  const preferred = new Set(params.preferredRefs ?? []);

  const byId = new Map<string, EvidenceObject[]>();
  for (const item of params.evidence) {
    const list = byId.get(item.id) ?? [];
    list.push(item);
    byId.set(item.id, list);
  }

  const supported: EvidenceObject[] = [];
  const supportedFamilies = new Set<AmountLabelFamily>();
  const seen = new Set<string>();
  for (const item of params.evidence) {
    if (seen.has(item.id)) continue;
    const haystack = evidenceHaystack(item);
    if (!haystack) continue;
    const occurrences = needles.flatMap((needle) =>
      wholeValueOccurrences(haystack, needle).map((at) => ({ at, needle })));
    if (occurrences.length === 0 && !preferred.has(item.id)) continue;
    seen.add(item.id);
    const page = item.location.page;
    const reject = (reason: ClaimEvidenceRejectionReason) => {
      rejections.push(page != null ? { evidence_id: item.id, reason, page } : { evidence_id: item.id, reason });
    };

    if (item.source_document_id && item.source_document_id !== params.documentId) {
      reject('source_identity_mismatch');
      continue;
    }
    const sameId = byId.get(item.id) ?? [];
    if (sameId.some((other) => !sameContent(other, item))) {
      reject('ambiguous_evidence_id');
      continue;
    }
    if (occurrences.length === 0) {
      reject('cited_value_not_stated');
      continue;
    }

    let firstReason: ClaimEvidenceRejectionReason | null = null;
    let accepted = false;
    for (const { at, needle } of occurrences) {
      let reason: ClaimEvidenceRejectionReason | null = null;
      let family: AmountLabelFamily | null = null;
      if (params.role.amountFamilies) {
        family = amountLabelFamilyBefore(haystack, at, evidenceLabel(item));
        reason = amountRejection(family, params.role.amountFamilies, params.role.allowUnlabeledAmount === true);
      }
      if (!reason) {
        for (const test of params.role.contextTests ?? []) {
          reason = test({ evidence: item, haystack, at, needle, value: params.value });
          if (reason) break;
        }
      }
      if (!reason) {
        accepted = true;
        if (family) supportedFamilies.add(family);
      } else if (!firstReason) {
        firstReason = reason;
      }
    }
    if (accepted) {
      supported.push(item);
    } else if (firstReason) {
      reject(firstReason);
    }
  }
  for (const ref of preferred) {
    if (!byId.has(ref)) rejections.push({ evidence_id: ref, reason: 'cited_evidence_unavailable' });
  }

  if (supported.length > 0 && params.role.amountFamilies && supportedFamilies.size > 0 && typeof params.value === 'number') {
    const claimed = params.value;
    const contradicting = labeledAmounts(
      params.evidence.filter((item) => !item.source_document_id || item.source_document_id === params.documentId),
      [...supportedFamilies],
    ).filter(({ amount }) => Math.abs(amount - claimed) > 0.005);
    if (contradicting.length > 0) {
      for (const { evidence } of contradicting) {
        rejections.push({ evidence_id: evidence.id, reason: 'contradictory_value', page: evidence.location.page });
      }
      return { supported: [], rejections, diagnostic: 'evidence_ambiguous_or_contradictory' };
    }
  }

  if (supported.length > 0 && params.role.contradictions) {
    const contradictions = params.role.contradictions(
      params.value,
      params.evidence.filter((item) => item.source_document_id === params.documentId),
      supported,
    );
    if (contradictions.length > 0) {
      rejections.push(...contradictions.map((item) => ({
        evidence_id: item.id, reason: 'contradictory_value' as const, page: item.location.page,
      })));
      return { supported: [], rejections, diagnostic: 'evidence_ambiguous_or_contradictory' };
    }
  }
  if (supported.length > 0) {
    const explicit = supported.filter((item) => preferred.has(item.id));
    return { supported: (explicit.length > 0 ? explicit : supported).slice(0, max), rejections, diagnostic: null };
  }
  if (rejections.length === 0) return { supported, rejections, diagnostic: 'field_not_explicitly_present' };
  if (rejections.every((rejection) => rejection.reason === 'source_identity_mismatch')) {
    return { supported, rejections, diagnostic: 'source_identity_mismatch' };
  }
  if (rejections.every((rejection) => rejection.reason === 'ambiguous_evidence_id' || rejection.reason === 'source_identity_mismatch')) {
    return { supported, rejections, diagnostic: 'evidence_ambiguous_or_contradictory' };
  }
  return { supported, rejections, diagnostic: 'evidence_semantically_insufficient' };
}

const REJECTION_TEXT: Readonly<Record<ClaimEvidenceRejectionReason, string>> = {
  source_identity_mismatch: 'evidence from a different source document',
  ambiguous_evidence_id: 'an evidence id this document defines twice',
  contract_ceiling_context: 'a contractual ceiling or not-to-exceed amount',
  invoice_amount_context: 'an invoice total or amount due',
  other_amount_family: 'another quantity (tax, retainage, credit, payment, rate, quantity, wage or subtotal)',
  role_unproven: 'a value with no label naming this field',
  billed_party_role: 'the billed party (bill to, client, customer or owner)',
  vendor_role: 'the issuer (vendor, contractor, payee or checks payable to)',
  other_date_role: 'a date of another role (such as bid, letting or award)',
  conditional_date: 'a date that depends on a pending approval',
  cited_value_not_stated: 'a citation that does not state the extracted value',
  cited_evidence_unavailable: 'a citation that could not be resolved',
  contradictory_value: 'a conflicting value for this field',
};

/** Operator-facing explanation of a diagnostic; the first sentence names the case. */
export function describeClaimEvidenceDiagnostic(
  diagnostic: ClaimEvidenceDiagnostic,
  rejections: readonly ClaimEvidenceRejection[] = [],
): string {
  switch (diagnostic) {
    case 'source_document_unavailable':
      return 'No evidence objects were produced for this document (empty parser output).';
    case 'source_page_unreadable':
      return 'The source text could not be read (no usable text layer), so the value has no readable evidence to bind to.';
    case 'field_not_explicitly_present':
      return 'No evidence span matched field labels, regex patterns, or literal field value in the extracted evidence set.';
    case 'evidence_ambiguous_or_contradictory':
      return 'The source states this field with conflicting values or ambiguous evidence; no evidence was attached. Confirm the value against the source.';
    case 'source_identity_mismatch':
      return 'The only evidence stating this value belongs to a different source document; it was not attached.';
    case 'evidence_semantically_insufficient': {
      const reasons = [...new Set(rejections.map((rejection) => rejection.reason))]
        .filter((reason) => reason !== 'source_identity_mismatch' && reason !== 'ambiguous_evidence_id')
        .map((reason) => REJECTION_TEXT[reason]);
      const pages = [...new Set(rejections.flatMap((rejection) => (rejection.page != null ? [rejection.page] : [])))]
        .sort((left, right) => left - right);
      const where = pages.length > 0 ? ` (page${pages.length === 1 ? '' : 's'} ${pages.join(', ')})` : '';
      return `The source evidence was rejected${where}. Found ${reasons.join(', ') || 'text of another role'}.`;
    }
    default:
      return 'No supporting evidence was attached.';
  }
}
