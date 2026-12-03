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
