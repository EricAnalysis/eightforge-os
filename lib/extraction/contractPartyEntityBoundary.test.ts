import { describe, expect, it } from 'vitest';
import { isPlausiblePartyName, trimPartyCapture } from '@/lib/invoices/invoiceFieldIdentity';
import { extractContractFields } from '@/lib/server/documentExtraction';

// Preserved Project Truth 3cc1a27 (party entity boundary), on synthetic text:
// a form label or table heading after "Owner:"/"Vendor:" and a name run into
// the next field's label were served as parties; a "hereinafter referred to
// as" definition clause stayed in a structured contractor.
describe('contract party entity boundary', () => {
  it('a party name is an entity, not a form label or table heading', () => {
    expect(isPlausiblePartyName('Description')).toBe(false);
    expect(isPlausiblePartyName('Unit Price')).toBe(false);
    expect(isPlausiblePartyName('Owner')).toBe(false);
    expect(isPlausiblePartyName('N/A')).toBe(false);
  });

  it('a party name ends before the next field label or a definition clause', () => {
    expect(isPlausiblePartyName('CTC Disaster Repsonse, Inc Address')).toBe(false);
    expect(isPlausiblePartyName('Phillips Heavy Inc , hereinafter referred to as')).toBe(false);
  });

  it('keeps legitimate parties', () => {
    for (const name of [
      'State of Tennessee', 'CTC Disaster Response, Inc', 'Mississippi Transportation Commission',
      'Phillips Heavy Inc', 'City of Bentonville', 'Looks Great Services of MS, Inc.', 'AshBritt',
    ]) expect(isPlausiblePartyName(name)).toBe(true);
  });

  it('labeled-field captures stop before the adjacent label', () => {
    expect(trimPartyCapture('CTC Disaster Repsonse, Inc Address: 123 Main St')).toBe('CTC Disaster Repsonse, Inc');
    expect(trimPartyCapture('Acme Hauling LLC Phone: 555-0100')).toBe('Acme Hauling LLC');
  });

  it('typed vendor from a bid form omits the next field label; a heading never becomes a party', () => {
    expect(extractContractFields('BID FORM Contractor: CTC Disaster Repsonse, Inc Address: 1 Main St, Jackson').vendor_name)
      .toBe('CTC Disaster Repsonse, Inc');
    expect(extractContractFields('PRICE SCHEDULE Vendor: Description Quantity Unit Price').vendor_name).toBeNull();
  });
});
