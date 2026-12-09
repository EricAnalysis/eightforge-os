// Invoice field identity: which text may be read as the issuer (vendor), the
// billed party (client), or a unit of measure, and which may not.
//
// Recovered from the preserved Project Truth branch (06815e2 / 479f7a6,
// ENG-2 / ENG-7 invoice side) without its claim-evidence dependencies, which
// are not part of main. `isPlausiblePartyName` is the same selection gate as
// the preserved lib/extraction/claimEvidence/partyNames.ts (with its 3cc1a27
// entity-boundary rules) and is the one gate the typed contract extractors
// also use; if that module lands later it should re-export this one rather
// than fork it.
//
// Nothing here invents a value. A candidate that fails a gate is dropped and
// the field stays null for operator review.

// Role labels carry an explicit ':' or '-' delimiter and the captured name
// starts with a real capital (no whole-pattern `i` flag). "from" is an
// ordinary word ("ROW to DMS", "hauled from ...") and is not a vendor label.
export const INVOICE_VENDOR_LABEL_RE =
  /(?<![A-Za-z])(?:[Vv]endor|VENDOR|[Cc]ontractor|CONTRACTOR|[Ss]eller|SELLER|[Pp]ayee|PAYEE|[Ss]upplier|SUPPLIER)\s*[:-]\s*([A-Z][A-Za-z0-9 &.,'()/-]{2,180})/;

export const INVOICE_CHECKS_PAYABLE_RE =
  /(?<![A-Za-z])(?:[Mm]ake all checks payable to|MAKE ALL CHECKS PAYABLE TO)\s+([A-Z][A-Za-z0-9 &.,'()/-]{2,180})/;

// The billed party. Whole-word label (so "Invoice Total" is never "Invoice To"
// + "tal"), optional delimiter, capitalised capture (so "the client requests
// payment" is never a client).
export const INVOICE_CLIENT_LABEL_RE =
  /(?<![A-Za-z])(?:(?:[Bb]ill(?:ed)?|BILL(?:ED)?)[ \t]+(?:[Tt]o|TO)|[Ii]nvoice[ \t]+[Tt]o|INVOICE[ \t]+TO|[Cc]lient|CLIENT|[Cc]ustomer|CUSTOMER|[Oo]wner|OWNER)(?![A-Za-z])[ \t]*[:-]?\s*([A-Z][A-Za-z0-9 &.,'()/-]{2,180})/;

// Labels whose own line carries no value; the value is on the next line.
export const INVOICE_CLIENT_LABEL_ONLY_LINE_RE =
  /^(?:bill(?:ed)?\s+to|invoice\s+to|client|customer|owner)\s*[:-]?$/i;

const CLAUSE_WORD_RE = /\b(?:shall|will|must|are|were|was|been|being|hereby|herein|hereto|hereunder|thereof|therein|whereas|pursuant|through|acting|duly|authorized|outside|included|needed|within|following|provided|accordance|responsible|required|between|agrees?)\b/i;
const MONEY_OR_QUANTITY_RE = /\$|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d{2}\b/;
const ROUTE_RE = /\b(?:ROW|DMS|FDS|TDSR|landfill)\s+to\b|\bto\s+(?:DMS|FDS|final\s+disposal)\b/i;
const STREET_RE = /\b(?:street|st\.|avenue|ave\.?|road|rd\.|suite|ste\.?|p\.?\s?o\.?\s+box|drive|dr\.|boulevard|blvd|highway|hwy|parkway|pkwy)\b/i;

// A name is an entity, not a form label or table heading, and it ends before
// the next field's label (preserved Project Truth 3cc1a27: a bid form served
// "Description" after "Owner:" and "CTC Disaster Repsonse, Inc Address" with
// the next field's label run into the name). The same vocabulary bounds
// labeled-field captures with trimPartyCapture.
export const PARTY_FIELD_LABEL_WORDS: readonly string[] = [
  'address', 'phone', 'telephone', 'tel', 'fax', 'email', 'e-mail', 'title', 'signature', 'date', 'dated',
  'attn', 'attention', 'contact', 'name', 'by', 'city', 'state', 'zip', 'description', 'quantity', 'qty',
  'unit', 'units', 'price', 'amount', 'total', 'item', 'items', 'no', 'number', 'rate', 'cost', 'extension',
  'classification', 'service', 'services', 'uom', 'owner', 'client', 'contractor', 'vendor', 'consultant', 'bidder', 'project', 'location', 'none', 'n/a', 'tbd',
];
const PARTY_LABEL_SET = new Set(PARTY_FIELD_LABEL_WORDS);
// Words that, as the last word of a capture, are the next field's label.
const TRAILING_LABEL_WORDS = [
  'Address', 'Phone', 'Telephone', 'Fax', 'Email', 'E-mail', 'Signature', 'Date', 'Attn', 'Attention',
  'Contact', 'Description',
];
const TRAILING_LABEL_SET = new Set(TRAILING_LABEL_WORDS.map((word) => word.toLowerCase()));

const PARTY_CAPTURE_BOUNDARY_RE = new RegExp(
  String.raw`\bhereinafter\b|(?<!\s)\s+(?:` + [...TRAILING_LABEL_WORDS, 'Owner', 'Client', 'Contractor', 'Vendor', 'Consultant', 'Name', 'Title'].join('|') + String.raw`)\b(?=\s*[:=]|\s*$)`,
  'i',
);

// Apply boundaries once to the bounded name capture.
export function trimPartyCapture(value: string): string {
  return value.split(PARTY_CAPTURE_BOUNDARY_RE, 1)[0]!.trim().replace(/[, (]+$/, '');
}

function partyWords(value: string): string[] {
  return value.split(/\s+/).map((word) => word.replace(/^[^A-Za-z0-9/]+|[^A-Za-z0-9/]+$/g, '').toLowerCase()).filter(Boolean);
}

/**
 * Whether a cleaned candidate can be a party's name: it starts with a capital
 * or digit and is not a clause or sentence fragment, a price or quantity row,
 * a route, a street address, a list of jurisdictions, a definition clause, or
 * a form label or table heading.
 */
export function isPlausiblePartyName(name: string | null | undefined): name is string {
  if (!name) return false;
  const value = name.trim();
  if (!/\p{L}/u.test(value) || value.length < 3 || !/^[\p{Lu}0-9]/u.test(value)) return false;
  if (/^(?:not applicable|to be (?:determined|provided|completed|named|inserted)|unknown|pending|blank|enter (?:name|here)|insert (?:name|here)|x{3,}|n\s*\/?\s*a)$/i.test(value)) return false;
  if (/^(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}$/i.test(value)) return false;
  if (value.includes(':') || /^(?:\d[/-])/.test(value)) return false;
  if (value.split(/\s+/).length > 12) return false;
  if (CLAUSE_WORD_RE.test(value)) return false;
  if (MONEY_OR_QUANTITY_RE.test(value) || ROUTE_RE.test(value)) return false;
  if (/^\d+\s/.test(value) && STREET_RE.test(value)) return false;
  if ((value.match(/\bCount(?:y|ies)\b/gi) ?? []).length >= 2) return false;
  if ((value.match(/\b(?:Parish|Municipality)\b/gi) ?? []).length >= 2) return false;
  if (/\bhereinafter\b|\breferred\s+to\s+as\b/i.test(value)) return false;
  const words = partyWords(value);
  if (words.length === 0 || words.every((word) => PARTY_LABEL_SET.has(word))) return false;
  if (words.length > 1 && TRAILING_LABEL_SET.has(words[words.length - 1]!)) return false;
  return true;
}

const LEGAL_ENTITY_LINE_RE =
  /^[A-Z][A-Za-z0-9 &.,'-]{1,80}?,?\s+(?:Inc\.?|INC\.?|LLC|L\.L\.C\.|Corp\.?|CORP\.?|Corporation|CORPORATION|Company|COMPANY|Co\.|CO\.|LP|LLP|Ltd\.?|LTD\.?)$/;

/**
 * The first of the opening lines that is only a legal-entity name (an invoice
 * letterhead). A line that follows a bill-to / client label, or that names the
 * billed party, is the recipient and never the letterhead.
 */
export function letterheadEntityLine(
  text: string,
  excludedNames: ReadonlyArray<string | null | undefined> = [],
): string | null {
  const excluded = new Set(
    excludedNames
      .map((name) => (name ?? '').replace(/\s+/g, ' ').trim().toLowerCase())
      .filter((name) => name.length > 0),
  );
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 8);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!LEGAL_ENTITY_LINE_RE.test(line)) continue;
    if (index > 0 && INVOICE_CLIENT_LABEL_ONLY_LINE_RE.test(lines[index - 1] ?? '')) continue;
    if (excluded.has(line.toLowerCase())) continue;
    return line;
  }
  return null;
}

// A unit-of-measure column is matched whole ("Unit", "U/M", "UOM", "Unit of
// Measure"), never by substring, so "Unit Price" is a rate and
// "Origin/Destination" is a route.
export const UNIT_HEADER_LABELS = new Set([
  'unit', 'uom', 'u m', 'um', 'unit of measure', 'units of measure', 'unit measure', 'measure',
]);
export const ROUTE_HEADER_LABELS = new Set([
  'origin destination', 'origin to destination', 'route', 'haul route', 'from to', 'origin', 'destination', 'haul from to',
]);

// A route reads "<place> to <place>", optionally led by "From".
export const ROUTE_VALUE_RE =
  /^(?:from\s+)?[A-Za-z0-9][A-Za-z0-9 .&'/-]{0,60}?\s+to\s+[A-Za-z0-9][A-Za-z0-9 .&'/-]{0,60}$/i;

const UNIT_OF_MEASURE_TOKENS = new Set([
  'CY', 'CYD', 'YD', 'YDS', 'EA', 'EACH', 'TON', 'TONS', 'TN', 'LS', 'HR', 'HRS', 'HOUR', 'HOURS', 'LF', 'SF', 'SY',
  'DOL', 'AC', 'ACRE', 'ACRES', 'LB', 'LBS', 'UNIT', 'UNITS', 'MI', 'MILE', 'MILES', 'DAY', 'DAYS', 'GAL', 'LOAD', 'LOADS',
]);

/** True when the value is only a unit of measure ("CY", "EA", "Ton"), never a code. */
export function isUnitOfMeasureToken(value: string | null | undefined): boolean {
  if (!value) return false;
  return UNIT_OF_MEASURE_TOKENS.has(value.trim().replace(/\.$/, '').toUpperCase());
}
