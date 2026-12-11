import { describe, expect, it } from 'vitest';

import type { NormalizedNodeDocument } from '@/lib/pipeline/types';
import { invoiceSkill } from '@/lib/skills/invoiceSkill';

const fact = (key: string, value: unknown) => ({ key, value, evidence_refs: [], confidence: 0.9 });

const doc = (
  id: string,
  family: string,
  options: { contractor?: string; text?: string; billed?: number; ceiling?: number } = {},
) => ({
  document_id: id,
  family,
  document_name: `${id}.pdf`,
  document_title: id,
  text_preview: options.text ?? '',
  evidence: [],
  facts: [],
  fact_map: {
    ...(options.contractor ? { contractor_name: fact('contractor_name', options.contractor) } : {}),
    ...(options.billed != null ? { billed_amount: fact('billed_amount', options.billed) } : {}),
    ...(options.ceiling != null ? { contract_ceiling: fact('contract_ceiling', options.ceiling) } : {}),
  },
}) as unknown as NormalizedNodeDocument;

function run(primary: NormalizedNodeDocument, related: NormalizedNodeDocument[]) {
  return invoiceSkill.run({
    primaryDocument: primary,
    relatedDocuments: related,
    projectName: null,
    allEvidenceById: new Map(),
  });
}

describe('invoice skill contract binding', () => {
  it('compares the billed amount with the contract the invoice is bound to, not the first uploaded', () => {
    const invoice = doc('inv', 'invoice', { contractor: 'Phillips Heavy Inc', billed: 600_000 });
    const output = run(invoice, [
      doc('other', 'contract', { contractor: 'Ash Britt', ceiling: 100_000 }),
      doc('bound', 'contract', { contractor: 'Phillips Heavy, Inc.', ceiling: 500_000 }),
    ]);
    const ceiling = output.decisions.find((decision) => decision.id === 'invoice:contract_ceiling_exceeded');
    expect(ceiling?.detail ?? '').toContain('500,000');
    expect(output.audit_notes.some((note) => note.id === 'audit:invoice:contract_unbound')).toBe(false);
  });

  it('a contradicted contract number leaves the invoice unbound: no ceiling check and a named gap', () => {
    const invoice = doc('inv', 'invoice', {
      contractor: 'Awarded Hauling Inc', text: 'Contract # 89633', billed: 600_000,
    });
    const output = run(invoice, [
      doc('base', 'contract', { contractor: 'Awarded Hauling Inc', text: 'Contract # 77120', ceiling: 100_000 }),
    ]);
    expect(output.decisions.some((decision) => decision.id === 'invoice:contract_ceiling_exceeded')).toBe(false);
    const gap = output.audit_notes.find((note) => note.id === 'audit:invoice:contract_unbound');
    expect(gap?.status).toBe('warning');
    expect(gap?.message).toContain('1 project contract record');
  });

  it('a PO number is never read as the contract number with the same digits', () => {
    const invoice = doc('inv', 'invoice', { text: 'PO No. 89633', billed: 600_000 });
    const output = run(invoice, [doc('base', 'contract', { text: 'Contract # 89633', ceiling: 100_000 })]);
    expect(output.decisions.some((decision) => decision.id === 'invoice:contract_ceiling_exceeded')).toBe(false);
    expect(output.audit_notes.some((note) => note.id === 'audit:invoice:contract_unbound')).toBe(true);
  });
});
