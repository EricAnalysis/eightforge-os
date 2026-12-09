import { describe, expect, it } from 'vitest';
import { extractInvoiceTypedFields } from '@/lib/invoices/invoiceParser';
import { extractNode } from '@/lib/pipeline/nodes/extractNode';
import { normalizeNode } from '@/lib/pipeline/nodes/normalizeNode';
import { invoiceSkill } from '@/lib/skills/invoiceSkill';

// Pinned synthetic invoices run through the qualified parser, the normalizer
// and the invoice decision, so the shared ledger sees what production sees.

// One PDF evidence object per printed line, so every amount cites its source.
function lineEvidence(documentId: string, text: string, kind: 'text' | 'table_row' = 'text') {
  return text.split('\n').filter(Boolean).map((line, index) => ({
    id: `${documentId}:line:${index + 1}`,
    kind,
    source_type: 'pdf',
    source_document_id: documentId,
    description: line,
    text: line,
    location: { page: 1, label: line },
    confidence: 0.9,
    weak: false,
  }));
}

function runChain(params: {
  documentId: string;
  text?: string;
  typedFields?: Record<string, unknown>;
  evidence?: ReturnType<typeof lineEvidence>;
}) {
  const text = params.text ?? '';
  const typed = params.typedFields ?? extractInvoiceTypedFields({ text });
  const extracted = extractNode({
    documentId: params.documentId,
    documentType: 'invoice',
    documentName: `${params.documentId}.pdf`,
    documentTitle: params.documentId,
    projectName: null,
    extractionData: {
      fields: { typed_fields: typed },
      extraction: { text_preview: text, content_layers_v1: { pdf: { evidence: params.evidence ?? lineEvidence(params.documentId, text) } } },
    },
    relatedDocs: [],
  });
  const normalized = normalizeNode(extracted);
  const document = normalized.primaryDocument;
  const output = invoiceSkill.run({
    primaryDocument: document,
    relatedDocuments: [],
    allEvidenceById: new Map(document.evidence.map((item) => [item.id, item])),
  } as never);
  return {
    typed,
    facts: document.fact_map,
    decision: output.decisions.find((decision) => decision.id.startsWith('invoice:amount_')),
  };
}

const HEADER = [
  'INVOICE',
  'Invoice Number: 2026-014',
  'Invoice Date: 04/03/2026',
  'Vendor: Example Debris Services LLC',
  'Bill To: Example County',
];
const LINES = [
  'Vegetative debris ROW to DMS 100 CYD $6.90 $690.00',
  'Stump removal 12 EA $45.50 $546.00',
];

describe('invoice reconciliation through parser, normalizer and decision', () => {
  it('a stated total its lines close to is confirmed', () => {
    const { typed, facts, decision } = runChain({
      documentId: 'invoice-closed',
      text: [...HEADER, ...LINES, 'Invoice Total $1,236.00'].join('\n'),
    });
    expect((typed.raw_sections as Record<string, unknown>).total_amount_basis).toBe('stated_total');
    expect(facts.billed_amount?.value).toBe(1236);
    expect(facts.billed_amount_basis).toBeUndefined();
    expect(decision?.id).toBe('invoice:amount_confirmed');
  });

  it('a stated total its lines do not close to is unreconciled, and its value is kept', () => {
    const { facts, decision } = runChain({
      documentId: 'invoice-open',
      text: [...HEADER, ...LINES, 'Invoice Total $1,286.00'].join('\n'),
    });
    expect(facts.billed_amount?.value).toBe(1286);
    expect(decision?.id).toBe('invoice:amount_unreconciled');
    expect(decision?.detail).toContain('$50.00 difference is unexplained');
  });

  it('a subtotal the parser copied into total_amount is not a stated total', () => {
    const { typed, facts, decision } = runChain({
      documentId: 'invoice-subtotal-only',
      text: [...HEADER, ...LINES, 'Subtotal $1,236.00'].join('\n'),
    });
    // The qualified parser's values are unchanged; only the role is recorded.
    expect(typed.total_amount).toBe(1236);
    expect((typed.raw_sections as Record<string, unknown>).total_amount_basis).toBe('subtotal_fallback');
    expect(facts.billed_amount?.value).toBe(1236);
    expect(facts.billed_amount_basis?.value).toBe('subtotal');
    expect(decision?.id).toBe('invoice:amount_lines_incomplete');
    expect(decision?.title).toBe('Invoice total not stated');
  });

  it('a billed amount taken from the line sum is recorded as such and not confirmed', () => {
    const { facts, decision } = runChain({
      documentId: 'invoice-line-sum',
      evidence: lineEvidence('invoice-line-sum', 'Haul 10 CYD $6.90 $69.00\nStumps 2 EA $45.50 $91.00', 'table_row'),
      typedFields: {
        invoice_number: '2026-015',
        line_items: [
          { description: 'Haul', quantity: 10, unit: 'CYD', unit_price: 6.9, line_total: 69 },
          { description: 'Stumps', quantity: 2, unit: 'EA', unit_price: 45.5, line_total: 91 },
        ],
      },
    });
    expect(facts.billed_amount?.value).toBe(160);
    expect(facts.billed_amount_basis?.value).toBe('line_sum');
    expect(decision?.id).toBe('invoice:amount_lines_incomplete');
    expect(decision?.detail).toContain('sum of the parsed lines');
  });

  it('G702: Current Payment Due is preserved as the billed amount; with no lines it is not reconciled', () => {
    const { typed, facts, decision } = runChain({
      documentId: 'invoice-g702',
      text: [
        'AIA DOCUMENT G702',
        'APPLICATION AND CERTIFICATE FOR PAYMENT',
        'Application No: 4',
        'Original Contract Sum $100,000.00',
        'Current Payment Due $1,250.00',
      ].join('\n'),
    });
    expect(typed.current_amount_due).toBe(1250);
    expect((typed.raw_sections as Record<string, unknown>).total_amount_basis).toBe('current_due');
    expect(facts.billed_amount?.value).toBe(1250);
    expect(facts.billed_amount_basis).toBeUndefined();
    expect(decision?.id).toBe('invoice:amount_lines_incomplete');
    expect(decision?.title).toBe('Billed amount stated; lines not reconciled');
  });
});
