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

  it('a printed unit price that contradicts its extension is not confirmed', () => {
    // 10 × $90.00 is $900.00, printed $1,000.00. The parser withholds $90 from
    // unit_price (unchanged behavior) and keeps it as rejected_unit_price.
    const { facts, decision } = runChain({
      documentId: 'invoice-contradicted-price',
      text: [...HEADER, 'Hazardous tree removal 10 EA $90.00 $1,000.00', 'Stump removal 12 EA $45.50 $546.00', 'Invoice Total $1,546.00'].join('\n'),
    });
    const line = (facts.line_items?.value as Array<Record<string, unknown>>)[0];
    expect(line).toMatchObject({ quantity: 10, unit_price: null, rejected_unit_price: 90, line_total: 1000 });
    expect(facts.billed_amount?.value).toBe(1546);
    expect(decision?.id).toBe('invoice:amount_unreconciled');
    expect(decision?.detail).toContain('not quantity × unit price');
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
    // A subtotal line is not billed-amount evidence (PR #320's evidence gate),
    // so the amount is never decided on, let alone confirmed.
    expect(decision?.id).toBe('invoice:amount_missing');
    expect(decision?.title).toBe('Billed amount needs source verification');
  });

  it('a billed amount calculated from cited line totals is recorded as such and not confirmed', () => {
    // Table rows that state each line total under a Total header, cited by the
    // lines: PR #320 grounds the sum as derived_inputs; the ledger still finds
    // no stated total to reconcile it to.
    const row = (id: string, cells: string[]) => ({
      id, kind: 'table_row' as const, source_type: 'pdf', source_document_id: 'invoice-line-sum',
      description: cells.join(' '), text: cells.join(' '),
      location: { page: 1, label: cells[0]!, header_context: ['Description', 'Qty', 'Unit Price', 'Total'] },
      metadata: { cells }, confidence: 0.9, weak: false,
    });
    const { facts, decision } = runChain({
      documentId: 'invoice-line-sum',
      evidence: [row('r1', ['Haul', '10', '$6.90', '$69.00']), row('r2', ['Stumps', '2', '$45.50', '$91.00'])] as never,
      typedFields: {
        invoice_number: '2026-015',
        line_items: [
          { description: 'Haul', quantity: 10, unit: 'CYD', unit_price: 6.9, line_total: 69, evidence_refs: ['r1'] },
          { description: 'Stumps', quantity: 2, unit: 'EA', unit_price: 45.5, line_total: 91, evidence_refs: ['r2'] },
        ],
      },
    });
    expect(facts.billed_amount?.value).toBe(160);
    expect(facts.billed_amount?.evidence_resolution).toBe('derived_inputs');
    expect(facts.billed_amount_basis?.value).toBe('line_sum');
    expect(decision?.id).toBe('invoice:amount_lines_incomplete');
    expect(decision?.title).toBe('Invoice total not stated');
    expect(decision?.detail).toContain('sum of the cited line totals');
    expect((decision as unknown as Record<string, unknown>).evidence_basis).toBe('derived_inputs');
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
