// Invoice party-name and invoice-number normalizers, shared by the typed
// invoice extractor (lib/invoices/invoiceParser.ts) and the located-span claim
// proof replay, so both apply exactly the same conversion. Moved unchanged from
// lib/invoices/invoiceParser.ts (cleanPartyName is exported here as
// cleanInvoicePartyName). Mirrored in SQL by
// extraction_authority_private.a2_invoice_party_name / a2_invoice_number.

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function restoreOcrWordSpacing(value: string): string {
  return normalizeWhitespace(
    value
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2'),
  );
}

export function cleanInvoicePartyName(value: string | null | undefined): string | null {
  if (!value) return null;
  let normalized = restoreOcrWordSpacing(value)
    .replace(/^(?:vendor|contractor|from|bill to|client|customer|owner)\s*[:\-]\s*/i, '')
    .replace(/^(?:make all checks payable to)\s*/i, '')
    .replace(/\b(?:thank you for your business|invoice no|fein|job due date)\b[\s\S]*$/i, '')
    .replace(/\b\d{3}[- ]\d{3}[- ]\d{4}\b/g, ' ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ' ')
    .replace(/\b\d{4}-\d{3,4}\b/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (normalized.length < 3) return null;
  if (/^\$?[\d,]+(?:\.\d+)?$/.test(normalized)) return null;
  if (normalized === normalized.toUpperCase()) {
    normalized = normalized
      .split(' ')
      .filter((token) => token.length > 0)
      .map((token) => {
        const bare = token.replace(/[^A-Z]/g, '');
        if (bare === 'LLC' || bare === 'LP' || bare === 'LLP' || bare === 'PLC' || bare === 'PC') {
          return token.toUpperCase();
        }
        if (bare === 'INC') {
          return token.endsWith('.') ? 'Inc.' : 'Inc.';
        }
        return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
      })
      .join(' ');
  }
  return normalized.length > 180 ? normalized.slice(0, 180).trim() : normalized;
}

export function normalizeCanonicalInvoiceNumber(
  value: string | null | undefined,
): string | null {
  if (!value) return null;

  const cleaned = restoreOcrWordSpacing(value)
    .toUpperCase()
    .replace(/[–—]/g, '-')
    .replace(/[_/\\]+/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, '-')
    .replace(/[^A-Z0-9-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .trim();

  if (!cleaned) return null;

  const yearDashNumber = cleaned.match(/^(\d{4})-0*(\d{1,3})$/);
  if (yearDashNumber) {
    return `${yearDashNumber[1]}-${yearDashNumber[2].padStart(3, '0')}`;
  }

  const compactYearNumber = cleaned.match(/^(\d{4})0*(\d{1,3})$/);
  if (compactYearNumber) {
    return `${compactYearNumber[1]}-${compactYearNumber[2].padStart(3, '0')}`;
  }

  const alphaNumber = cleaned.match(/^([A-Z]+)-?0*(\d+)$/);
  if (alphaNumber) {
    return `${alphaNumber[1]}-${alphaNumber[2]}`;
  }

  return cleaned;
}

const INVOICE_STATUS_WORDS = new Set(['paid', 'open', 'pending', 'draft', 'void', 'unpaid', 'final']);

/** A status word read whole (never a substring: "Unpaid" is not "PAID"), upper-cased as the extractor stores it. */
export function invoiceStatusTransform(capture: string): string | null {
  const word = capture.trim().toLowerCase();
  return INVOICE_STATUS_WORDS.has(word) ? word.toUpperCase() : null;
}
