import { describe, expect, it } from 'vitest';

import {
  amountClaimRole,
  amountLabelFamilyBefore,
  assessValueEvidence,
  describeClaimEvidenceDiagnostic,
} from './claimSupport';
import type { EvidenceObject } from '@/lib/extraction/types';

// Pinned synthetic fixtures: the original invoice/contract corpus is not in Git.
const DOC = 'doc-invoice-1';

function ev(id: string, text: string, opts: { doc?: string; page?: number; label?: string } = {}): EvidenceObject {
  return {
    id,
    kind: 'text',
    source_type: 'pdf',
    source_document_id: opts.doc ?? DOC,
    description: text,
    text,
    location: { page: opts.page ?? 1, ...(opts.label ? { label: opts.label } : {}) },
    confidence: 0.9,
    weak: false,
  };
}

const billed = amountClaimRole('invoice', 'billed_amount');
const ceiling = amountClaimRole('contract', 'contract_ceiling');

describe('amountLabelFamilyBefore', () => {
  it.each([
    ['Invoice Total: $', 'invoice_total'],
    ['Current Amount Due ........ ', 'invoice_amount_due'],
    ['Please remit ', 'invoice_amount_due'],
    ['Not to exceed $', 'contract_ceiling'],
    ['Contract Total: ', 'contract_ceiling'],
    ['Previous Total ', 'other_amount'],
    ['Sales Tax: ', 'other_amount'],
    ['Retainage (10%) ', null],
    ['Unit Price ', 'other_amount'],
    ['Subtotal ', 'invoice_subtotal'],
    ['Debris hauling 46,615.00 CY ', null],
  ])('%s -> %s', (prefix, family) => {
    expect(amountLabelFamilyBefore(`${prefix}1,000.00`, prefix.length)).toBe(family);
  });

  it('reads a label closing the line directly above a value that opens its line', () => {
    const text = 'Invoice Total\n$1,000.00';
    expect(amountLabelFamilyBefore(text, text.indexOf('$'))).toBe('invoice_total');
    const ceilingText = 'Not to exceed:\n  1,000.00';
    expect(amountLabelFamilyBefore(ceilingText, ceilingText.indexOf('1'))).toBe('contract_ceiling');
    // The line above ends in a value, not a label: no family, and the field label still applies.
    const rowText = 'Hauling 500.00\n$1,000.00';
    expect(amountLabelFamilyBefore(rowText, rowText.indexOf('$'))).toBeNull();
    expect(amountLabelFamilyBefore(rowText, rowText.indexOf('$'), 'Amount Due')).toBe('invoice_amount_due');
    // Words before the value on its own line still decide; the line above is not consulted.
    const ownLine = 'Invoice Total\nSales Tax: 1,000.00';
    expect(amountLabelFamilyBefore(ownLine, ownLine.indexOf('1,'))).toBe('other_amount');
  });

  it('binds an invoice total whose label sits on the line above', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 1000, role: billed,
      evidence: [ev('e1', 'Invoice Total\n$1,000.00')],
    });
    expect(result.supported.map((item) => item.id)).toEqual(['e1']);
  });

  it('reads a form field label when the value opens its text', () => {
    expect(amountLabelFamilyBefore('$300.00', 0, 'Amount Due')).toBe('invoice_amount_due');
  });
});

describe('assessValueEvidence', () => {
  it('binds an exact, labeled, source-bound invoice total', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 12500, role: billed,
      evidence: [ev('e1', 'Invoice Total: $12,500.00')],
    });
    expect(result.supported.map((item) => item.id)).toEqual(['e1']);
    expect(result.diagnostic).toBeNull();
  });

  it('never confirms an invoice total from an unrelated contractual ceiling', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 50000, role: billed,
      evidence: [ev('e1', 'Compensation shall not exceed $50,000.00 for the term.', { page: 3 })],
    });
    expect(result.supported).toEqual([]);
    expect(result.rejections).toEqual([{ evidence_id: 'e1', reason: 'contract_ceiling_context', page: 3 }]);
    expect(result.diagnostic).toBe('evidence_semantically_insufficient');
    expect(describeClaimEvidenceDiagnostic(result.diagnostic!, result.rejections))
      .toBe('The value appears in the source only as a contractual ceiling or not-to-exceed amount (page 3); that text does not support this field.');
  });

  it('never confirms a contract ceiling from an invoice total', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 50000, role: ceiling,
      evidence: [ev('e1', 'Invoice Total: $50,000.00')],
    });
    expect(result.rejections[0]?.reason).toBe('invoice_amount_context');
    expect(result.supported).toEqual([]);
  });

  it('keeps unlabeled ceiling text acceptable (ceiling vocabulary is owned by the contract normalizer)', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 50000, role: ceiling,
      evidence: [ev('e1', 'Total Amount Payable under this Agreement $50,000.00')],
    });
    expect(result.supported.map((item) => item.id)).toEqual(['e1']);
  });

  it('does not attribute a negative adjustment as a positive amount', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 25, role: billed,
      evidence: [ev('e1', 'Credit: -$25.00'), ev('e2', 'Adjustment (25.00)'), ev('e3', 'Due 01/25/2026')],
    });
    expect(result.supported).toEqual([]);
    expect(result.rejections).toEqual([]);
    expect(result.diagnostic).toBe('field_not_explicitly_present');
  });

  it('rejects a quantity, unit price, tax or wage figure as the billed amount', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 46, role: billed,
      evidence: [
        ev('q', 'Qty 46'),
        ev('u', 'Unit Price $46.00'),
        ev('t', 'Sales Tax: $46.00'),
        ev('w', 'Prevailing wage $46.00 per hour'),
      ],
    });
    expect(result.supported).toEqual([]);
    expect(result.rejections.map((rejection) => rejection.reason))
      .toEqual(['other_amount_family', 'other_amount_family', 'other_amount_family', 'other_amount_family']);
  });

  it('treats an unlabeled matching figure as role-unproven for an invoice amount', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 46615, role: billed,
      evidence: [ev('row', 'ROW to DMS 46,615.00 27.00 1,258,605.00')],
    });
    expect(result.rejections).toEqual([{ evidence_id: 'row', reason: 'role_unproven', page: 1 }]);
    expect(result.diagnostic).toBe('evidence_semantically_insufficient');
  });

  it('withholds evidence when the document states the same role with another amount', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 1000, role: billed,
      evidence: [ev('a', 'Invoice Total $1,000.00', { page: 1 }), ev('b', 'Invoice Total $1,200.00', { page: 2 })],
    });
    expect(result.supported).toEqual([]);
    expect(result.diagnostic).toBe('evidence_ambiguous_or_contradictory');
  });

  it('does not treat a line total or a bare count as a contradicting total', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 1000, role: billed,
      evidence: [ev('a', 'Invoice Total $1,000.00'), ev('b', 'Line Total $400.00'), ev('c', 'Total 3 items')],
    });
    expect(result.supported.map((item) => item.id)).toEqual(['a']);
  });

  it('rejects matching evidence that carries another document identity', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 12500, role: billed,
      evidence: [ev('e1', 'Invoice Total: $12,500.00', { doc: 'doc-other' })],
    });
    expect(result.rejections).toEqual([{ evidence_id: 'e1', reason: 'source_identity_mismatch', page: 1 }]);
    expect(result.diagnostic).toBe('source_identity_mismatch');
  });

  it('refuses an evidence id the document defines twice with different content', () => {
    const result = assessValueEvidence({
      documentId: DOC, value: 12500, role: billed,
      evidence: [ev('dup', 'Invoice Total: $12,500.00'), ev('dup', 'Invoice Total: $9,000.00')],
    });
    expect(result.supported).toEqual([]);
    expect(result.rejections[0]?.reason).toBe('ambiguous_evidence_id');
    expect(result.diagnostic).toBe('evidence_ambiguous_or_contradictory');
  });

  it('distinguishes an unavailable document from an unreadable source', () => {
    expect(assessValueEvidence({ documentId: DOC, value: 1, role: billed, evidence: [] }).diagnostic)
      .toBe('source_document_unavailable');
    expect(assessValueEvidence({
      documentId: DOC, value: 1, role: billed, evidence: [],
      gaps: [{ id: 'g', category: 'missing_text', severity: 'critical', message: 'x', source: 'pdf' }],
    }).diagnostic).toBe('source_page_unreadable');
  });

  it('applies only identity and whole-token rules to facts with no amount role', () => {
    const role = amountClaimRole('invoice', 'invoice_number');
    const result = assessValueEvidence({
      documentId: DOC, value: 'INV-1042', role,
      evidence: [ev('a', 'Reference INV-10421'), ev('b', 'Invoice # INV-1042')],
    });
    expect(result.supported.map((item) => item.id)).toEqual(['b']);
  });
});
