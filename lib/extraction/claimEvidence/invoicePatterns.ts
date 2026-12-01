// Invoice number and date patterns, shared by the typed invoice extractor
// (lib/invoices/invoiceParser.ts) and the located-span invoice claim proofs
// (invoiceClaimSpans.ts), so both match exactly the same text. Moved unchanged
// from lib/invoices/invoiceParser.ts so the extraction layer does not import
// from lib/invoices (the same arrangement as invoiceNames.ts).

export const DATE_CAPTURE =
  '(?:\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]\\d{2,4}'
  + '|(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+\\d{1,2},?\\s+\\d{4}'
  + '|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+\\d{4}'
  + '|\\d{1,2}(?:st|nd|rd|th)?\\s+day\\s+of\\s+(?:January|February|March|April|May|June|July|August|September|October|November|December),?\\s+\\d{4})';

export const INVOICE_NUMBER_RE =
  /(?:invoice\s*(?:#|no\.?|number)\s*[:=]?\s*)([A-Za-z0-9][A-Za-z0-9\-\/]+)/i;
export const DATE_RANGE_RE = new RegExp(
  `(?:service|billing|invoice)?\\s*period[^A-Za-z0-9]{0,16}(?:from\\s*)?(${DATE_CAPTURE})\\s*(?:through|to|\\-|–|—)\\s*(${DATE_CAPTURE})`,
  'i',
);
export const THROUGH_ONLY_RE = new RegExp(
  `\\b(?:period\\s+through|period\\s+ending|through)\\b[^0-9A-Za-z]{0,12}(${DATE_CAPTURE})`,
  'i',
);
