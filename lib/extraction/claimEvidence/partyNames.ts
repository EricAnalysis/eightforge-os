// Party-name cleaning used by the evidence_v1 contract parser and the typed
// contract extractor, shared with the located-span claim-proof replay. Moved
// unchanged from lib/server/documentEvidencePipelineV1.ts (takeBestNameCandidate)
// and lib/server/documentExtraction.ts (cleanContractPartyName).
import { stripUnsafeTextControls } from '@/lib/extraction/textSanitization';

export function takeBestNameCandidate(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\s{2,}/g, ' ')
    .replace(/\b(the)\b/gi, '')
    .replace(/[“”"]/g, '')
    .trim();
  if (cleaned.length < 3) return null;
  if (
    /\b(?:contract|vendor)\s+no\.?\b/i.test(cleaned) ||
    /^no\.?\s*[A-Za-z0-9-]+$/i.test(cleaned) ||
    /\b(?:acknowledg(?:ment)?|notary|subscribed and sworn|my commission expires|docusign envelope id)\b/i.test(cleaned)
  ) {
    return null;
  }
  // Avoid capturing long clause text; cap to a reasonable org name length.
  return cleaned.length > 120 ? cleaned.slice(0, 120).trim() : cleaned;
}

function normalizeWhitespace(s: string): string {
  return stripUnsafeTextControls(s).trim().replace(/\s+/g, ' ').trim();
}

/** The typed contract extractor's vendor_name cleaning (mirrored by a2_contract_party_name). */
export function cleanContractPartyName(value: string | null): string | null {
  if (!value) return null;

  let cleaned = normalizeWhitespace(value)
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  cleaned = cleaned.replace(/^[,;:()"'`\-]+/, '').trim();
  cleaned = cleaned
    .replace(/\s*\(?hereinafter\b[\s\S]*$/i, '')
    .replace(/\s+THIS\s+CONTRACT\b[\s\S]*$/i, '')
    .replace(/\s+on\s+this\b[\s\S]*$/i, '')
    .trim();
  cleaned = cleaned.replace(/[|,;:()\-"'\s]+$/g, '').trim();

  return cleaned.length >= 3 ? cleaned : null;
}

// Project truth review ENG-2 (2026-12-04): selection gate for a party name.
// Applied when choosing among candidate matches, never inside the transforms
// above (the A2 verifier replays those transforms over the located capture, so
// they must not change). A rejected candidate lets the chain fall through to
// the next attempt or leaves the party unknown; it never invents a name.
const CLAUSE_WORD_RE = /\b(?:shall|will|must|are|were|was|been|being|hereby|herein|hereto|hereunder|thereof|therein|whereas|pursuant|through|acting|duly|authorized|outside|included|needed|within|following|provided|accordance|responsible|required|between|agrees?)\b/i;
const MONEY_OR_QUANTITY_RE = /\$|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d{2}\b/;
const ROUTE_RE = /\b(?:ROW|DMS|FDS|TDSR|landfill)\s+to\b|\bto\s+(?:DMS|FDS|final\s+disposal)\b/i;
const STREET_RE = /\b(?:street|st\.|avenue|ave\.?|road|rd\.|suite|ste\.?|p\.?\s?o\.?\s+box|drive|dr\.|boulevard|blvd|highway|hwy|parkway|pkwy)\b/i;

/**
 * Whether a cleaned candidate can be a contracting party's name: it starts
 * with a capital or digit, is not a clause or sentence fragment, a price or
 * quantity row, a route, a street address, or a list of jurisdictions.
 */
export function isPlausiblePartyName(name: string | null | undefined): name is string {
  if (!name) return false;
  const value = name.trim();
  if (value.length < 3 || !/^[A-Z0-9]/.test(value)) return false;
  if (value.split(/\s+/).length > 12) return false;
  if (CLAUSE_WORD_RE.test(value)) return false;
  if (MONEY_OR_QUANTITY_RE.test(value) || ROUTE_RE.test(value)) return false;
  if (/^\d+\s+[A-Za-z]/.test(value) || (STREET_RE.test(value) && /\d/.test(value))) return false;
  if ((value.match(/\bCount(?:y|ies)\b/gi) ?? []).length >= 2) return false;
  if ((value.match(/\b(?:Parish|Municipality)\b/gi) ?? []).length >= 2) return false;
  return true;
}
