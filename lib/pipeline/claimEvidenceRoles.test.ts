import { describe, expect, it } from 'vitest';

import { assessValueEvidence } from '@/lib/extraction/claimEvidence/claimSupport';
import { claimRoleForPipelineFact } from './claimEvidenceRoles';
import type { EvidenceObject } from '@/lib/extraction/types';

const DOC = 'doc-1';

function ev(id: string, text: string, label?: string): EvidenceObject {
  return {
    id, kind: label ? 'form_field' : 'text', source_type: 'pdf', source_document_id: DOC, description: text, text,
    location: { page: 1, ...(label ? { label } : {}) }, confidence: 0.9, weak: false,
  };
}

function assess(family: string, key: string, value: string, evidence: EvidenceObject[]) {
  return assessValueEvidence({ documentId: DOC, value, evidence, role: claimRoleForPipelineFact(family, key) });
}

describe('party claim roles (PR #318 labels)', () => {
  it('never reads the invoice vendor from the billed party', () => {
    const result = assess('invoice', 'contractor_name', 'Acme Debris LLC', [ev('b', 'Bill To: Acme Debris LLC')]);
    expect(result.supported).toEqual([]);
    expect(result.rejections.map((rejection) => rejection.reason)).toEqual(['billed_party_role']);
    expect(result.diagnostic).toBe('evidence_semantically_insufficient');
  });

  it('binds the vendor where a vendor label names it', () => {
    const result = assess('invoice', 'contractor_name', 'Acme Debris LLC', [
      ev('b', 'Bill To: Acme Debris LLC'),
      ev('v', 'Vendor: Acme Debris LLC'),
    ]);
    expect(result.supported.map((item) => item.id)).toEqual(['v']);
  });

  it('reads a form field labeled as the billed party as that role', () => {
    const result = assess('invoice', 'contractor_name', 'City of Springfield', [ev('f', 'City of Springfield', 'Bill To')]);
    expect(result.rejections.map((rejection) => rejection.reason)).toEqual(['billed_party_role']);
  });

  it('never reads the billed party or owner from the issuer', () => {
    expect(assess('invoice', 'client_name', 'Acme Debris LLC', [ev('v', 'Make all checks payable to Acme Debris LLC')])
      .rejections.map((rejection) => rejection.reason)).toEqual(['vendor_role']);
    expect(assess('contract', 'owner_name', 'Acme Debris LLC', [ev('c', 'CONTRACTOR: Acme Debris LLC')])
      .rejections.map((rejection) => rejection.reason)).toEqual(['vendor_role']);
    expect(assess('contract', 'owner_name', 'Acme Debris LLC', [ev('f', 'Acme Debris LLC', 'Contractor:')])
      .rejections.map((rejection) => rejection.reason)).toEqual(['vendor_role']);
  });

  it('keeps unlabeled prose naming the party acceptable', () => {
    const result = assess('contract', 'contractor_name', 'Looks Great Services of MS, Inc.', [
      ev('s', 'The contractor shall be Looks Great Services of MS, Inc. for debris removal.'),
    ]);
    expect(result.supported.map((item) => item.id)).toEqual(['s']);
  });

  it('rejects a contractor named only as the owner of a contract', () => {
    const result = assess('contract', 'contractor_name', 'Town of Hillsdale', [ev('o', 'Owner: Town of Hillsdale')]);
    expect(result.rejections.map((rejection) => rejection.reason)).toEqual(['billed_party_role']);
  });
});
