import type { EvidenceObject } from '@/lib/extraction/types';

/**
 * Document-qualified evidence identity.
 *
 * Parsers mint evidence ids per document (`pdf:text:p3:b1`, `pdf:line:p1:4`),
 * so the same id names different text in two documents. An id is therefore
 * only an identity together with the document that owns it. Stored ids are not
 * rewritten: callers that hold evidence from more than one document resolve a
 * reference through its document, never through the bare id alone.
 */

export const QUALIFIED_EVIDENCE_KEY_SEPARATOR = '::';

export function qualifiedEvidenceKey(documentId: string, evidenceId: string): string {
  return `${documentId}${QUALIFIED_EVIDENCE_KEY_SEPARATOR}${evidenceId}`;
}

function sameEvidence(left: EvidenceObject, right: EvidenceObject): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Index of evidence drawn from several documents.
 *
 * - Every evidence object is reachable by `qualifiedEvidenceKey(source_document_id, id)`.
 * - A bare id is kept for compatibility with readers that still pass bare refs:
 *   it names the primary document's evidence when the primary document has it,
 *   otherwise the one document that has it. A bare id two non-primary
 *   documents share is ambiguous and is left out rather than resolved to
 *   whichever document came last.
 * - An id one document defines twice with different content is ambiguous in
 *   that document and is left out under both keys.
 */
export function buildDocumentQualifiedEvidenceIndex(
  evidence: readonly EvidenceObject[],
  primaryDocumentId: string | null,
): Map<string, EvidenceObject> {
  const qualified = new Map<string, EvidenceObject>();
  const ambiguousQualified = new Set<string>();
  for (const item of evidence) {
    const key = qualifiedEvidenceKey(item.source_document_id, item.id);
    const existing = qualified.get(key);
    if (existing && !sameEvidence(existing, item)) ambiguousQualified.add(key);
    else if (!existing) qualified.set(key, item);
  }
  for (const key of ambiguousQualified) qualified.delete(key);

  const byBareId = new Map<string, EvidenceObject[]>();
  for (const item of qualified.values()) {
    const list = byBareId.get(item.id) ?? [];
    list.push(item);
    byBareId.set(item.id, list);
  }

  const index = new Map<string, EvidenceObject>(qualified);
  for (const [id, owners] of byBareId) {
    const primary = primaryDocumentId
      ? owners.find((owner) => owner.source_document_id === primaryDocumentId)
      : undefined;
    const chosen = primary ?? (owners.length === 1 ? owners[0] : undefined);
    // Qualified keys are written first; a bare id never replaces one.
    if (chosen && !index.has(id)) index.set(id, chosen);
  }
  return index;
}

/** Resolves a fact's references inside the document that owns the fact. */
export function evidenceForDocumentRefs(
  refs: readonly string[],
  documentId: string,
  index: ReadonlyMap<string, EvidenceObject>,
): EvidenceObject[] {
  const out: EvidenceObject[] = [];
  const seen = new Set<EvidenceObject>();
  for (const ref of refs) {
    const evidence = index.get(qualifiedEvidenceKey(documentId, ref));
    if (!evidence || seen.has(evidence)) continue;
    seen.add(evidence);
    out.push(evidence);
  }
  return out;
}

export type EvidenceRefIdentityCheck = Readonly<{
  /** Refs that name this document's own evidence. */
  bound: string[];
  /** Refs that name evidence carrying another document's identity. */
  mismatched: string[];
}>;

/**
 * Splits a fact's references by source identity. A ref that resolves to an
 * evidence object of another document is a source identity mismatch; a ref
 * that does not resolve in the document's evidence at all is left bound (it may
 * name an anchor outside the evidence list) and is never invented.
 */
export function checkEvidenceRefIdentity(
  refs: readonly string[],
  documentId: string,
  documentEvidence: readonly EvidenceObject[],
): EvidenceRefIdentityCheck {
  const owners = new Map<string, Set<string>>();
  for (const item of documentEvidence) {
    const set = owners.get(item.id) ?? new Set<string>();
    set.add(item.source_document_id || documentId);
    owners.set(item.id, set);
  }
  const bound: string[] = [];
  const mismatched: string[] = [];
  for (const ref of refs) {
    const set = owners.get(ref);
    if (set && !set.has(documentId)) mismatched.push(ref);
    else bound.push(ref);
  }
  return { bound, mismatched };
}
