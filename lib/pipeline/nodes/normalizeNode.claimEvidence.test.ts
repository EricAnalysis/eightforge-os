import { describe, expect, it } from 'vitest';

import { buildDocumentQualifiedEvidenceIndex } from '@/lib/extraction/claimEvidence/evidenceIdentity';
import type { EvidenceObject } from '@/lib/extraction/types';
import { extractNode } from '@/lib/pipeline/nodes/extractNode';
import { normalizeNode } from '@/lib/pipeline/nodes/normalizeNode';
import { evidenceForFact } from '@/lib/skills/shared';

// Pinned synthetic equivalents of the historical adverse anchors (V1-15, ENG-2/ENG-7);
// the original client documents are not in Git.

function pdfEvidence(id: string, documentId: string, page: number, text: string, label = 'Body'): EvidenceObject {
  return {
    id, kind: 'text', source_type: 'pdf', source_document_id: documentId, description: text, text,
    location: { page, label }, confidence: 0.9, weak: false,
  };
}

function extraction(typedFields: Record<string, unknown>, evidence: EvidenceObject[]): Record<string, unknown> {
  return {
    fields: { typed_fields: typedFields },
    extraction: { text_preview: 'invoice', content_layers_v1: { pdf: { evidence } } },
  };
}

function normalizeInvoice(typedFields: Record<string, unknown>, evidence: EvidenceObject[]) {
  const documentId = 'invoice-claim-evidence';
  return normalizeNode(extractNode({
    documentId,
    documentType: 'invoice',
    documentName: 'invoice.pdf',
    documentTitle: 'Invoice',
    projectName: null,
    extractionData: extraction(typedFields, evidence.map((item) => ({ ...item, source_document_id: documentId }))),
    relatedDocs: [],
  }));
}

describe('normalizeNode claim-evidence support', () => {
  it('leaves an invoice total unanchored when the only matching text is a contractual ceiling', () => {
    const normalized = normalizeInvoice(
      { current_amount_due: 50000 },
      [pdfEvidence('ev-terms', '', 2, 'Compensation shall not exceed $50,000.00 under the master agreement.', 'Terms')],
    );
    const billed = normalized.primaryDocument.fact_map.billed_amount!;
    expect(billed.value).toBe(50000);
    expect(billed.evidence_refs).toEqual([]);
    expect(billed.evidence_resolution).toBe('none');
    expect(billed.evidence_diagnostic).toBe('evidence_semantically_insufficient');
    expect(billed.evidence_rejections).toEqual([{ evidence_id: 'ev-terms', reason: 'contract_ceiling_context', page: 2 }]);
    expect(billed.missing_source_context[0]).toContain('contractual ceiling');
    // The existing missing-citation path carries it to the operator.
    expect(normalized.gaps.some((gap) => gap.category === 'missing_fact_citation' && gap.message.startsWith('Billed Amount:')))
      .toBe(true);
  });

  it('still anchors a labeled amount due by value fallback', () => {
    const normalized = normalizeInvoice(
      { current_amount_due: 9800 },
      [pdfEvidence('ev-due', '', 1, 'Balance Due: 9,800.00 upon receipt', 'Summary')],
    );
    const billed = normalized.primaryDocument.fact_map.billed_amount!;
    expect(billed.evidence_resolution).toBe('value_fallback');
    expect(billed.evidence_refs).toEqual(['ev-due']);
    expect(billed.evidence_diagnostic).toBeUndefined();
  });

  it('does not anchor a positive amount to a negative adjustment', () => {
    const normalized = normalizeInvoice(
      { current_amount_due: 25 },
      [pdfEvidence('ev-credit', '', 1, 'Credit memo applied: -$25.00', 'Credits')],
    );
    const billed = normalized.primaryDocument.fact_map.billed_amount!;
    expect(billed.evidence_refs).toEqual([]);
    expect(billed.evidence_diagnostic).toBe('field_not_explicitly_present');
  });

  it('resolves a fact citation inside its own document when another document reuses the evidence id', () => {
    const invoiceId = 'invoice-primary';
    const contractId = 'contract-related';
    const sharedId = 'pdf:text:p1:b1';
    const extracted = extractNode({
      documentId: invoiceId,
      documentType: 'invoice',
      documentName: 'invoice.pdf',
      documentTitle: 'Invoice',
      projectName: null,
      extractionData: extraction(
        { current_amount_due: 12500 },
        [pdfEvidence(sharedId, invoiceId, 1, 'Invoice Total: $12,500.00', 'Totals')],
      ),
      relatedDocs: [{
        id: contractId,
        document_type: 'contract',
        name: 'contract.pdf',
        extraction: extraction({}, [pdfEvidence(sharedId, contractId, 1, 'Not to exceed $12,500.00', 'Terms')]),
      }],
    });
    const normalized = normalizeNode(extracted);
    const billed = normalized.primaryDocument.fact_map.billed_amount!;
    expect(billed.evidence_refs).toEqual([sharedId]);

    // Before: a bare-id map lets the related contract (last) replace the invoice's evidence.
    const bare = new Map(normalized.evidence.map((item) => [item.id, item]));
    expect(evidenceForFact(billed, bare)).toEqual([]);
    expect(bare.get(sharedId)?.source_document_id).toBe(contractId);

    // After: the document-qualified index the decision node builds resolves the invoice's own text.
    const index = buildDocumentQualifiedEvidenceIndex(normalized.evidence, invoiceId);
    const resolved = evidenceForFact(billed, index);
    expect(resolved).toHaveLength(1);
    expect(resolved[0]!.source_document_id).toBe(invoiceId);
    expect(resolved[0]!.text).toBe('Invoice Total: $12,500.00');
  });
});
