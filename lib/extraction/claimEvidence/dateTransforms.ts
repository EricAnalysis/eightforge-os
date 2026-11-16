// Date conversions used by the evidence_v1 contract parser, shared with the
// located-span claim-proof replay so both apply the same conversion.
// Moved unchanged from lib/server/documentEvidencePipelineV1.ts.

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;
const MONTH_MAP: Record<string, number> = Object.fromEntries(
  MONTHS.map((name, idx) => [name.toLowerCase(), idx + 1]),
) as Record<string, number>;

export function ordinalDayMonthYearToIso(value: string): string | null {
  // Input shape (from ORDINAL_EXECUTED_DATE_RE capture):
  // "28th day of August, 2025"
  const normalized = value.replace(/\s+/g, ' ').trim();
  const m = /^(\d{1,2})(?:st|nd|rd|th)\s+day\s+of\s+(January|February|March|April|May|June|July|August|September|October|November|December),?\s+(\d{4})$/i.exec(normalized);
  if (!m) return null;
  const day = Number(m[1]);
  const year = Number(m[3]);
  if (!Number.isFinite(day) || day < 1 || day > 31) return null;
  if (!Number.isFinite(year) || year < 1900 || year > 2100) return null;
  const monthName = m[2].toLowerCase();
  const monthMap: Record<string, number> = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  };
  const month = monthMap[monthName];
  if (!month) return null;
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

export function monthDayYearToIso(value: string): string | null {
  const normalized = value.replace(/\s+/g, ' ').trim();
  const m = /^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})$/i.exec(normalized);
  if (!m) return null;
  const month = MONTH_MAP[m[1].toLowerCase()] ?? 0;
  const day = Number(m[2]);
  const year = Number(m[3]);
  if (!month || day < 1 || day > 31 || year < 1900 || year > 2100) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function numericDateToIso(value: string): string | null {
  const normalized = value.trim();
  const m = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/.exec(normalized);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const yearRaw = Number(m[3]);
  const year = yearRaw < 100 ? 2000 + yearRaw : yearRaw;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2100) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function anyDateToIso(value: string): string | null {
  const cleaned = value
    .replace(/\b(?:the\s+date\s+of|date\s+of)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (
    ordinalDayMonthYearToIso(cleaned) ??
    monthDayYearToIso(cleaned) ??
    numericDateToIso(cleaned) ??
    null
  );
}
