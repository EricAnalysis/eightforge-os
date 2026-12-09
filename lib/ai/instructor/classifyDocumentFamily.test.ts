import { describe, expect, it } from 'vitest';
import { CONTRACT_INTELLIGENCE_REAL_FIXTURES } from '../../../tests/fixtures/contracts/contractIntelligence.realFixtures';
import { classifyDocumentFamily } from './classifyDocumentFamily';

// Project truth review ENG-4 (2026-12-04): incidental invoice mention versus a
// genuine invoice. Synthetic previews; deterministic routing only.

const base = { documentType: null, title: null, mimeType: 'application/pdf' } as const;

describe('document family: incidental invoice mention', () => {
  it('routes a scope of work that only describes invoicing as a contract document', async () => {
    const result = await classifyDocumentFamily({
      ...base,
      fileName: 'Scope of Work.pdf',
      textPreview: 'SCOPE OF WORK. The Contractor shall remove eligible debris. The Contractor shall invoice the County monthly for completed work, supported by load tickets.',
    });
    expect(result.family).toBe('contract');
    expect(result.reasons.join(' ')).toMatch(/incidentally/);
  });

  it('keeps a genuine invoice an invoice even when it cites the contract', async () => {
    const result = await classifyDocumentFamily({
      ...base,
      fileName: 'scan_0042.pdf',
      textPreview: 'PHILLIPS HEAVY, INC. Invoice No: GOD-H02 Bill To: City of Goodlettsville Contract 89633 Amount Due $1,258,605.00',
    });
    expect(result.family).toBe('invoice');
  });

  it('does not let an invoice filename override contractual content', async () => {
    const result = await classifyDocumentFamily({
      ...base,
      fileName: 'Invoice 2026-002.pdf',
      textPreview: 'Emergency agreement for disaster debris removal services. 1A Vegetative collect remove haul.',
    });
    expect(result.family).toBe('contract');
  });

  it('leaves prior routing unchanged when there are no contractual cues', async () => {
    const result = await classifyDocumentFamily({
      ...base,
      fileName: 'letter.pdf',
      textPreview: 'Please find the attached invoice for your records.',
    });
    expect(result.family).toBe('invoice');
  });
});

// ENG-4 hardening: the structural invoice signal needs a value, not a phrase.
describe('document family: structural invoice signal needs a value', () => {
  const classify = (fileName: string, textPreview: string) =>
    classifyDocumentFamily({ ...base, fileName, textPreview });

  it.each(CONTRACT_INTELLIGENCE_REAL_FIXTURES.map((f) => [f.id, f.source_label, f.page_text.join(' ')]))(
    'preserved real contract fixture %s stays a contract',
    async (_id, sourceLabel, text) => {
      const result = await classify(sourceLabel, text);
      expect(result.family).toBe('contract');
    },
  );

  it('routes the preserved Bentonville waterway contract (invoice or pay application clause) as a contract', async () => {
    const fixture = CONTRACT_INTELLIGENCE_REAL_FIXTURES.find((f) => f.id === 'bentonville_waterway_debris');
    expect(fixture).toBeDefined();
    const result = await classify(fixture!.source_label, fixture!.page_text.join(' '));
    expect(result.family).toBe('contract');
    expect(result.reasons.join(' ')).toMatch(/incidentally/);
  });

  it.each([
    ['invoice number and ...', 'SCOPE OF WORK. Each invoice shall include the invoice number and the contract number, supported by load tickets.'],
    ['invoice no later than ...', 'SCOPE OF WORK. The Contractor shall submit each invoice no later than the 10th of the month.'],
    ['pay applications monthly', 'SCOPE OF WORK. The Contractor shall submit pay applications monthly to the County for approved work.'],
    ['application for payment on ...', 'STATEMENT OF WORK. Contractor shall submit an application for payment on the first of each month.'],
    ['remittance / total due prose', 'SCOPE OF WORK. Invoices are paid within 30 days; remittance will be made to the address on file and the total due shall not exceed the NTE.'],
  ])('keeps a scope of work with prose "%s" a contract document', async (_label, text) => {
    const result = await classify('Scope of Work.pdf', text);
    expect(result.family).toBe('contract');
  });

  it.each([
    ['bare INVOICE heading with a contract citation', 'INVOICE Phillips Heavy Inc. Services under Contract 89633 for emergency debris removal. Total $5,000.00'],
    ['INVOICE heading with unlabeled number', 'INVOICE 2026-002 Phillips Heavy, Inc. Contract 89633 Total $5,000.00 Terms and Conditions: net 30'],
    ['Pay Application No.', 'Pay Application No. 3 Contract Sum to Date $1,000,000 Retainage $50,000 per agreement'],
    ['Application for Payment No.', 'Application for Payment No. 4 Contract 89633 Phillips Heavy'],
    ['PAY APP #', 'PAY APP #3 Contract Sum to Date $1,000,000 Retainage $50,000 per agreement'],
  ])('keeps a genuine document with %s an invoice', async (_label, text) => {
    const result = await classify('scan_0042.pdf', text);
    expect(result.family).toBe('invoice');
  });

  it('leaves an ambiguous PDF on the safe generic fallback', async () => {
    const result = await classify('scan.pdf', 'Hello world');
    expect(result.family).toBe('generic');
    expect(result.source).toBe('fallback');
  });
});
