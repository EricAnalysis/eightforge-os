// Party-name cleaning used by the evidence_v1 contract parser, shared with the
// located-span claim-proof replay. Moved unchanged from
// lib/server/documentEvidencePipelineV1.ts.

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
