import { describe, expect, it } from 'vitest';
import { requiredGuardedDocumentIds } from './projectValidator';

// V1 operational continuity (D-2): which unavailable documents hold a guarded
// validation run. Required governing evidence holds it; an unrelated, detached,
// retired or deleted document does not (it contributes no facts instead).
const families = (governing: Record<string, string[]> = {}) => ({
  contract: [], invoice: [], rate_sheet: [], ...governing,
}) as unknown as Parameters<typeof requiredGuardedDocumentIds>[0]['governingDocumentIds'];
const categories = (contract_identity: string[] = [], pricing: string[] = []) =>
  ({ contract_identity, pricing, amendments: [] }) as unknown as Parameters<typeof requiredGuardedDocumentIds>[0]['truthCategoryDocumentIds'];
const required = (o: Partial<Parameters<typeof requiredGuardedDocumentIds>[0]> = {}) => requiredGuardedDocumentIds({
  governingDocumentIds: families({ contract: ['base'] }), truthCategoryDocumentIds: categories(['base']),
  ceilingDocumentIds: ['base'], validationInvoiceDocumentIds: [], excludedDocumentIds: new Set(), deletedDocumentIds: new Set(), ...o,
}).sort();

describe('required guarded documents (D-2)', () => {
  it('the governing contract is required', () => {
    expect(required()).toEqual(['base']);
  });
  it('an amendment on the governing ceiling chain is required', () => {
    expect(required({ ceilingDocumentIds: ['a1', 'base'] })).toEqual(['a1', 'base']);
  });
  it('pricing documents and invoices in the validation scope are required', () => {
    expect(required({ truthCategoryDocumentIds: categories(['base'], ['rates']), validationInvoiceDocumentIds: ['inv-1'] }))
      .toEqual(['base', 'inv-1', 'rates']);
  });
  it('the governing document of every family is required', () => {
    expect(required({ governingDocumentIds: families({ contract: ['base'], invoice: ['inv-gov'] }) })).toEqual(['base', 'inv-gov']);
  });
  it('a detached or unrelated document is not required', () => {
    expect(required()).not.toContain('detached');
  });
  it('an excluded (archived, superseded, reference-only, duplicate, voided) document is never required', () => {
    expect(required({ ceilingDocumentIds: ['a1', 'base'], excludedDocumentIds: new Set(['a1']) })).toEqual(['base']);
  });
  it('a soft-deleted document is never required', () => {
    expect(required({ validationInvoiceDocumentIds: ['inv-1'], deletedDocumentIds: new Set(['inv-1']) })).toEqual(['base']);
  });
});
