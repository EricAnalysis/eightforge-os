import {
  amountClaimRole,
  type ClaimContext,
  type ClaimContextTest,
  type ClaimRole,
} from '@/lib/extraction/claimEvidence/claimSupport';
import { contractDateClaimTest } from '@/lib/extraction/claimEvidence/contractDateClaimRoles';
import {
  INVOICE_CHECKS_PAYABLE_RE,
  INVOICE_CLIENT_LABEL_ONLY_LINE_RE,
  INVOICE_CLIENT_LABEL_RE,
  INVOICE_VENDOR_LABEL_RE,
} from '@/lib/invoices/invoiceFieldIdentity';

/**
 * Claim roles for pipeline facts: the amount label families from
 * claimEvidence/claimSupport plus party role tests built from the invoice field
 * identity labels (PR #318). The party tests reuse those exact patterns; they
 * do not define a second notion of who is a vendor or a billed party.
 *
 * Lives in the pipeline layer because lib/extraction may not import
 * lib/invoices (architecture import boundaries).
 */

const LABEL_GAP_RE = /^[\s:=#.|\-–—_*]*$/;

// The value may follow its label on the same line or on the very next line
// ("Invoice Date" / "01/15/2026"); only separator characters stand between them.
export const INVOICE_DATE_VALUE_RE = /(?:\binvoice[ \t]+date\b|(?:^|[\n|])[ \t]*date\b)[ \t:=.|\-–—]*(?:\r?\n[ \t:=.|\-–—]*)?(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|[A-Za-z]{3,9} +\d{1,2},? +\d{4})(?![\w/-])/i;
const INVOICE_NUMBER_VALUE_RE = /(?:\binvoice[ \t]*(?:number\b|no\.?\b|#)|(?:^|[\n|])[ \t]*invoice\s*[:|])[ \t:=.|#]*(?:\r?\n[ \t:=.|#]*)?([A-Z0-9][A-Z0-9._/-]*)/i;

const statedAsInvoiceDate: ClaimContextTest = (context) =>
  capturedAtOccurrence(INVOICE_DATE_VALUE_RE, context, true) ? null : 'other_date_role';

const statedAsInvoiceNumber: ClaimContextTest = (context) =>
  capturedAtOccurrence(INVOICE_NUMBER_VALUE_RE, context, true) ? null : 'role_unproven';

function withFlags(re: RegExp, flags: string): RegExp {
  const merged = [...new Set([...re.flags, ...flags])].join('');
  return new RegExp(re.source, merged);
}

/** True when `re`'s capture group 1 starts exactly at the value occurrence. */
function capturedAtOccurrence(re: RegExp, context: ClaimContext, exact = false): boolean {
  const global = withFlags(re, 'gd');
  for (const match of context.haystack.matchAll(global)) {
    const span = (match as RegExpMatchArray & { indices?: Array<[number, number] | undefined> }).indices?.[1];
    if (span && (exact
      ? span[0] === context.at && span[1] === context.at + context.needle.length
      : span[0] <= context.at && span[1] >= context.at + context.needle.length)) return true;
  }
  return false;
}

/** The evidence's own label, when the value opens the evidence text right after it. */
function labelOwningOccurrence(context: ClaimContext): string | null {
  const label = context.evidence.location.label?.trim();
  if (!label) return null;
  const head = context.haystack.slice(0, context.at);
  if (!head.startsWith(context.evidence.location.label ?? '')) return null;
  return LABEL_GAP_RE.test(head.slice((context.evidence.location.label ?? '').length)) ? label : null;
}

/** The value is named as the billed party: "Bill To: X", "Client: X", "Owner: X", or a field labeled so. */
export const statedAsBilledParty: ClaimContextTest = (context) => {
  if (capturedAtOccurrence(INVOICE_CLIENT_LABEL_RE, context)) return 'billed_party_role';
  const label = labelOwningOccurrence(context);
  if (label && INVOICE_CLIENT_LABEL_ONLY_LINE_RE.test(label)) return 'billed_party_role';
  return null;
};

/** The value is named as the issuer: "Vendor: X", "Contractor: X", "Make all checks payable to X", or a field labeled so. */
export const statedAsVendor: ClaimContextTest = (context) => {
  if (capturedAtOccurrence(INVOICE_VENDOR_LABEL_RE, context)) return 'vendor_role';
  if (capturedAtOccurrence(INVOICE_CHECKS_PAYABLE_RE, context)) return 'vendor_role';
  const label = labelOwningOccurrence(context);
  // The same vendor label pattern, applied to the field's label with a probe value.
  if (label && INVOICE_VENDOR_LABEL_RE.exec(`${label.replace(/[\s:-]+$/, '')}: Probe`)?.[1] === 'Probe') return 'vendor_role';
  return null;
};

/**
 * The role a pipeline fact claims, for both direct and value-fallback evidence support.
 * `extraTests` lets a caller add role tests owned by another module (for
 * example contract date roles) without this module defining them.
 */
export function claimRoleForPipelineFact(
  family: string,
  key: string,
  extraTests: readonly ClaimContextTest[] = [],
): ClaimRole {
  const amount = amountClaimRole(family, key);
  const tests: ClaimContextTest[] = [...extraTests];
  // Contract dates keep the role PR #319's date-role labels give them.
  const dateTest = family === 'contract' ? contractDateClaimTest(key) : null;
  if (dateTest) tests.push(dateTest);
  // The issuer / contractor side must not be read from a billed-party label.
  if (key === 'contractor_name') tests.push(statedAsBilledParty);
  // The billed party / owner side must not be read from an issuer label.
  if (key === 'client_name' || key === 'owner_name') tests.push(statedAsVendor);
  if (family === 'invoice' && key === 'invoice_date') tests.push(statedAsInvoiceDate);
  if (family === 'invoice' && key === 'invoice_number') tests.push(statedAsInvoiceNumber);
  return {
    ...amount,
    verifyExplicit: amount.amountFamilies != null || tests.length > 0,
    ...(tests.length > 0 ? { contextTests: tests } : {}),
  };
}
