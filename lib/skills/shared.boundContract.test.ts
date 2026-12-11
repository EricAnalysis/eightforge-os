import { describe, expect, it } from 'vitest';

import type { NormalizedNodeDocument } from '@/lib/pipeline/types';
import { findBoundContract, statedContractReferences } from '@/lib/skills/shared';

const doc = (id: string, family: string, contractor?: string, text = '') => ({
  document_id: id,
  family,
  text_preview: text,
  evidence: [],
  fact_map: contractor ? { contractor_name: { value: contractor } } : {},
}) as unknown as NormalizedNodeDocument;

describe('invoice to contract binding', () => {
  const invoice = doc('inv', 'invoice', 'Phillips Heavy Inc');

  it('binds by contractor, not by order', () => {
    const bound = findBoundContract(invoice, [doc('a', 'contract', 'Ash Britt'), doc('b', 'contract', 'Phillips Heavy, Inc.')]);
    expect(bound?.document_id).toBe('b');
  });

  it('stays unbound when several contracts could apply', () => {
    expect(findBoundContract(doc('inv', 'invoice'), [doc('a', 'contract'), doc('b', 'contract')])).toBeNull();
  });

  it('never binds another contractor', () => {
    expect(findBoundContract(invoice, [doc('a', 'contract', 'Ash Britt')])).toBeNull();
  });

  it('binds by a stated contract number before party or order', () => {
    const numbered = doc('inv', 'invoice', undefined, 'Invoice 1042 Contract No. 89633 Debris removal');
    const bound = findBoundContract(numbered, [
      doc('mou', 'contract', undefined, 'Memorandum of Understanding, Contract No. 77120'),
      doc('base', 'contract', undefined, 'SWC 820 Contract No. 89633'),
    ]);
    expect(bound?.document_id).toBe('base');
  });

  it('stays unbound when the number and the billed party point at different contracts', () => {
    const numbered = doc('inv', 'invoice', 'Phillips Heavy Inc', 'Contract # 89633');
    expect(findBoundContract(numbered, [doc('a', 'contract', 'Ash Britt', 'Contract # 89633')])).toBeNull();
  });

  it('does not bind the only contract when the invoice cites a number that contract does not carry', () => {
    const numbered = doc('inv', 'invoice', undefined, 'PO Number: 4500123');
    expect(findBoundContract(numbered, [doc('a', 'contract', undefined, 'Agreement for services')])).toBeNull();
  });

  // FRI independent acceptance (2026-12-06), V1-11 relational controls.
  it('binds on an exact number with a consistent party', () => {
    expect(findBoundContract(doc('inv', 'invoice', 'Awarded Hauling Inc', 'Contract # 89633'),
      [doc('base', 'contract', 'Awarded Hauling Inc', 'Contract # 89633')])?.document_id).toBe('base');
  });

  it('a contradicted contract number does not fall back to the party', () => {
    expect(findBoundContract(doc('inv', 'invoice', 'Awarded Hauling Inc', 'Contract # 89633'),
      [doc('base', 'contract', 'Awarded Hauling Inc', 'Contract # 77120')])).toBeNull();
  });

  it('a PO number never matches a contract number with the same digits', () => {
    expect(findBoundContract(doc('inv', 'invoice', undefined, 'PO No. 89633'),
      [doc('base', 'contract', undefined, 'Contract # 89633')])).toBeNull();
  });

  it('an abbreviated substring of a different legal entity is not the same party', () => {
    expect(findBoundContract(doc('inv', 'invoice', 'Acme Inc'), [doc('base', 'contract', 'Acme Southern Inc')])).toBeNull();
  });

  it('a PO number the contract does not carry leaves the party match intact', () => {
    expect(findBoundContract(doc('inv', 'invoice', 'Phillips Heavy Inc', 'PO Number: 4500123'),
      [doc('a', 'contract', 'Ash Britt'), doc('b', 'contract', 'Phillips Heavy, Inc.', 'Contract No. 89633')])?.document_id).toBe('b');
  });

  it('holds a cited base contract even when the contractor agrees', () => {
    const invoice = doc('invoice', 'invoice', 'Phillips Heavy Inc', 'Contract No. 89633; PO No. 4500123');
    expect(findBoundContract(invoice, [
      doc('contract', 'contract', 'Phillips Heavy Inc', 'PO No. 4500123'),
    ])).toBeNull();
  });

  it('refuses a contradictory number and a dependent instrument', () => {
    const invoice = doc('invoice', 'invoice', undefined, 'Edison Contract #85445');
    expect(findBoundContract(invoice, [
      doc('contract', 'contract', undefined, 'Edison Contract #85445; Edison Contract #85444'),
    ])).toBeNull();
    expect(findBoundContract(invoice, [
      { ...doc('mou', 'contract', undefined, 'Edison Contract #85445'), document_title: 'MOU #4' },
    ])).toBeNull();
  });
});

describe('contract reference namespaces', () => {
  it('namespaces contract, PO, bid and SWC numbers separately', () => {
    const references = statedContractReferences(doc('x', 'invoice', undefined,
      'Contract No. 89633; PO Number: 89633; Bid # B-2026-14; SWC No. 820'));
    expect([...references].sort()).toEqual(['bid:B202614', 'contract:89633', 'po:89633', 'swc:820']);
  });

  it('reads qualified base references from whitespace-normalized source evidence', () => {
    const references = statedContractReferences(doc('x', 'invoice', undefined,
      'Edison\n Contract  No. 85444; Statewide Contract #820; Contract #85444'));
    expect([...references].sort()).toEqual(['contract:85444', 'edison:85444', 'swc:820']);
  });

  it('an SWC number never binds to a contract number with the same digits', () => {
    expect(findBoundContract(doc('inv', 'invoice', undefined, 'SWC No. 820'),
      [doc('base', 'contract', undefined, 'Contract No. 820')])).toBeNull();
  });

  it('two contracts sharing the invoice number leave it unbound', () => {
    const invoice = doc('inv', 'invoice', undefined, 'Contract # 89633');
    expect(findBoundContract(invoice, [
      doc('a', 'contract', undefined, 'Contract # 89633'),
      doc('b', 'contract', undefined, 'Contract No. 89633'),
    ])).toBeNull();
  });

  it('upload order never decides: the same inputs reversed give the same binding', () => {
    const contracts = [doc('a', 'contract', 'Ash Britt'), doc('b', 'contract', 'Phillips Heavy, Inc.')];
    const invoice = doc('inv', 'invoice', 'Phillips Heavy Inc');
    expect(findBoundContract(invoice, contracts)?.document_id).toBe('b');
    expect(findBoundContract(invoice, [...contracts].reverse())?.document_id).toBe('b');
  });

  it('the only contract binds an invoice that states no number and no party', () => {
    expect(findBoundContract(doc('inv', 'invoice'), [doc('only', 'contract', 'Ash Britt')])?.document_id).toBe('only');
  });
});
