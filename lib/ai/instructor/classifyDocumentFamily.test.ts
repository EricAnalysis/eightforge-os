import { describe, expect, it } from 'vitest';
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

  it('keeps an invoice-named file an invoice', async () => {
    const result = await classifyDocumentFamily({
      ...base,
      fileName: 'Invoice 2026-002.pdf',
      textPreview: 'Emergency agreement for disaster debris removal services. 1A Vegetative collect remove haul.',
    });
    expect(result.family).toBe('invoice');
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
