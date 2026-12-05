import type { EvidenceObject } from '@/lib/extraction/types';
import { writtenDateToIso } from '@/lib/extraction/contractDateRoles';

/** The text a value is searched in: label, text, value and nearby text, ' | '-joined. */
export function evidenceHaystack(evidence: EvidenceObject): string {
  return [
    evidence.location.label,
    evidence.text,
    evidence.value != null ? String(evidence.value) : '',
    typeof evidence.location.nearby_text === 'string' ? evidence.location.nearby_text : '',
  ]
    .filter(Boolean)
    .join(' | ');
}

/** Strings / number formats to search for in evidence text when label/regex grounding failed. */
export function collectValueNeedles(value: unknown): string[] {
  const out: string[] = [];
  if (typeof value === 'string') {
    const t = value.trim();
    if (t.length > 0) out.push(t);

    // If value is an ISO date (YYYY-MM-DD), also search for common document renderings.
    // This helps ground normalized dates back to PDF text like "August 28, 2025" or
    // "28th day of August, 2025".
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(writtenDateToIso(t) ?? '');
    if (iso) {
      const year = iso[1];
      const month = Number(iso[2]);
      const day = Number(iso[3]);
      const monthNames = [
        '', 'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December',
      ];
      const monthName = monthNames[month] ?? '';
      if (monthName && day >= 1 && day <= 31) {
        out.push(iso[0]);
        out.push(`${month}/${day}/${year}`, `${iso[2]}/${iso[3]}/${year}`);
        out.push(`${month}/${day}/${year.slice(2)}`, `${iso[2]}/${iso[3]}/${year.slice(2)}`);
        out.push(`${month}-${day}-${year}`, `${iso[2]}-${iso[3]}-${year}`);
        out.push(`${month}-${day}-${year.slice(2)}`, `${iso[2]}-${iso[3]}-${year.slice(2)}`);
        out.push(`${monthName.slice(0, 3)} ${day}, ${year}`);
        out.push(`${monthName} ${day} ${year}`);
        out.push(`${monthName} ${day}, ${year}`);
        const suffix =
          day % 10 === 1 && day % 100 !== 11 ? 'st'
          : day % 10 === 2 && day % 100 !== 12 ? 'nd'
          : day % 10 === 3 && day % 100 !== 13 ? 'rd'
          : 'th';
        out.push(`${day}${suffix} day of ${monthName}, ${year}`);
        out.push(`${day}${suffix} day of ${monthName} ${year}`);
        out.push(`${day} day of ${monthName}, ${year}`);
        out.push(`${day}${suffix} ${monthName} ${year.slice(2)}`);
      }
    }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    out.push(String(value));
    const rounded = Math.round(value);
    if (Math.abs(value - rounded) < 1e-9) {
      out.push(rounded.toLocaleString('en-US'));
    } else if (Math.abs(value * 100 - Math.round(value * 100)) < 1e-6) {
      // Cents written out: 25.5 is stated in the source as "25.50" or "1,234.50".
      // A whole-token match no longer finds "25.5" inside "25.50", so the
      // two-decimal renderings are needles of their own.
      out.push(value.toFixed(2));
      out.push(value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    }
    if (Math.abs(value * 100 - Math.round(value * 100)) < 1e-6) {
      out.push(
        new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: 'USD',
          maximumFractionDigits: 2,
        }).format(value),
      );
      if (value < 0) {
        const digits = Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
        const cents = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        for (const number of new Set([digits, cents, digits.replaceAll(',', ''), cents.replaceAll(',', '')])) {
          out.push(`−${number}`, `−$${number}`, `(${number})`, `($${number})`, `$-${number}`, `$−${number}`);
        }
      }
    }
  }
  return [...new Set(out)];
}

/**
 * True when the needle stands in the text as its own token. Evidence that merely
 * contains the characters ("25" inside "2025-01-01" or "$250.00") does not
 * state the value.
 *
 * FRI independent acceptance (2026-12-06), V1-15: a numeric needle also keeps
 * its sign and its token role. A positive 25 is not stated by "-25.00" or
 * "(25.00)" (sign), by "2026-01-25" or "01/25/2026" (a date's component), or
 * by "25th" (an ordinal). Date renderings that carry their own ordinal
 * ("28th day of August, 2025") include it in the needle, so they still match.
 */
export function containsWholeValue(haystack: string, needle: string): boolean {
  return wholeValueOccurrences(haystack, needle, 1).length > 0;
}

/**
 * Every offset at which `needle` stands in `haystack` as its own token, under
 * the same sign, token and date/ordinal rules as `containsWholeValue`. Offsets
 * index the original haystack (lower-casing preserves length for the ASCII
 * needles values produce), so a caller can read the context the value stands in.
 */
export function wholeValueOccurrences(haystack: string, needle: string, max = 16): number[] {
  const hay = haystack.toLowerCase();
  const find = needle.toLowerCase();
  const found: number[] = [];
  if (!find || hay.length !== haystack.length) return found;
  const startsWithDigit = /^\d/.test(find);
  const endsWithDigit = /\d$/.test(find);
  const numericNeedle = /^\(?[-−+]?\$?[-−+]?\d[\d,]*(?:\.\d+)?\)?$/.test(find);
  const unsigned = /^\$?\d/.test(find);
  for (let at = hay.indexOf(find); at >= 0; at = hay.indexOf(find, at + 1)) {
    const before = hay.slice(Math.max(0, at - 96), at);
    const after = hay.slice(at + find.length, at + find.length + 12);
    // A digit, letter, or numeric separator joining more digits extends the token.
    if (/[\p{L}\p{N}]$/u.test(before) || (startsWithDigit && /\d[.,]$/.test(before))) continue;
    // A bare number followed by an ordinal suffix is an ordinal ("25th"); a
    // date needle ("August 28") still matches its ordinal rendering.
    if (/^[\p{L}\p{N}]/u.test(after)
      && (numericNeedle || !(endsWithDigit && /^(st|nd|rd|th)(?![\p{L}])/u.test(after)))) continue;
    // "25.00" still states 25; "25.50" and "25,000" do not.
    if (endsWithDigit && /^[.,]\d/.test(after)
      && !(numericNeedle && !find.includes('.') && /^\.00(?![\p{L}\p{N}]|[.,]\d)/u.test(after))) continue;
    if (numericNeedle) {
      // Sign: a minus, or an accounting parenthesis, makes it another number.
      if (unsigned && /[-−(][ \t]*\$?[ \t]*$/.test(before)) continue;
      if (endsWithDigit && /\d[.,]\$?$/.test(before)) continue;
      // Date or code component: "2026-01-25", "01/25/2026", "25-01".
      if (/\d[-/]$/.test(before) || /^[-/][\p{L}\p{N}]/u.test(after)) continue;
    }
    found.push(at);
    if (found.length >= max) break;
  }
  return found;
}

/**
 * True when the needle stands in the text as its own token. Evidence that merely
 * contains the characters ("25" inside "2025-01-01" or "$250.00") does not
 * state the value.
 */
export function containsWholeValue(haystack: string, needle: string): boolean {
  const hay = haystack.toLowerCase();
  const find = needle.toLowerCase();
  if (!find) return false;
  const startsWithDigit = /^\d/.test(find);
  const endsWithDigit = /\d$/.test(find);
  for (let at = hay.indexOf(find); at >= 0; at = hay.indexOf(find, at + 1)) {
    const before = hay.slice(Math.max(0, at - 2), at);
    const after = hay.slice(at + find.length, at + find.length + 3);
    // A digit, letter, or numeric separator joining more digits extends the token.
    if (/[\p{L}\p{N}]$/u.test(before) || (startsWithDigit && /\d[.,]$/.test(before))) continue;
    if (/^[\p{L}\p{N}]/u.test(after) && !(endsWithDigit && /^(st|nd|rd|th)(?![\p{L}])/u.test(after))) continue;
    // "25.00" still states 25; "25.50" and "25,000" do not.
    if (endsWithDigit && /^[.,]\d/.test(after) && !/^\.00(?!\d)/.test(after)) continue;
    return true;
  }
  return false;
}

export function hasInspectableValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * Match evidence objects whose text/value contains the normalized field value.
 * Used when primary label/regex grounding produced no evidence refs.
 */
export function findEvidenceByValueMatch(
  evidence: EvidenceObject[],
  value: unknown,
  options?: { max?: number },
): EvidenceObject[] {
  if (typeof value === 'boolean') return [];
  const needles = collectValueNeedles(value);
  if (needles.length === 0) return [];
  const max = options?.max ?? 8;
  const hits: EvidenceObject[] = [];
  const seen = new Set<string>();
  for (const ev of evidence) {
    const hay = evidenceHaystack(ev).toLowerCase();
    if (!hay) continue;
    for (const n of needles) {
      if (n.length >= 2 && containsWholeValue(hay, n)) {
        if (!seen.has(ev.id)) {
          seen.add(ev.id);
          hits.push(ev);
        }
        break;
      }
    }
    if (hits.length >= max) break;
  }
  return hits;
}
