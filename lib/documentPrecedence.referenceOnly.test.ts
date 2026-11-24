import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import {
  resolveDocumentPrecedence,
  resolveDocumentTruthCategoryIds,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
} from './documentPrecedence';
import { resolveCanonicalProjectTruthSections } from './projectFacts';
import { buildDocumentIntelligence } from './documentIntelligence';
import type { DocumentIntelligenceOutput } from './types/documentIntelligence';

/**
 * F-2 (EML Phase A audit, 2026-11-18): a document an operator explicitly
 * classified as `reference_only` must never become the governing contract
 * through ranking, upload recency, or the absence of a stronger contract. It
 * stays a considered evidence contributor. (A-03 closure: the former override
 * plus rank 1 exception is withdrawn; see documentPrecedence.ts.)
 */

const PROJECT = 'project-ref';

function doc(overrides: Partial<DocumentPrecedenceRecord> & { id: string }): DocumentPrecedenceRecord {
  return {
    project_id: PROJECT,
    title: overrides.id,
    name: `${overrides.id}.pdf`,
    document_type: 'contract',
    created_at: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function rel(
  source: string,
  target: string,
  type: string,
  projectId: string | null = PROJECT,
): DocumentRelationshipRecord {
  return {
    id: `${source}:${type}:${target}`,
    project_id: projectId,
    source_document_id: source,
    target_document_id: target,
    relationship_type: type,
  };
}

function contractFamily(documents: DocumentPrecedenceRecord[], relationships: DocumentRelationshipRecord[] = []) {
  const families = resolveDocumentPrecedence({ documents, relationships });
  const contract = families.find((family) => family.family === 'contract');
  return { families, contract };
}

describe('reference_only authority (F-2)', () => {
  it('a reference-only document that is the only contract-family document does not govern', () => {
    const { families, contract } = contractFamily([
      doc({ id: 'email-ref', authority_status: 'reference_only', document_type: 'contract' }),
    ]);
    assert.ok(contract);
    assert.equal(contract.governing_document_id, null);
    assert.equal(contract.governing_reason, null);
    // Still an evidence contributor: considered and listed, never governing.
    assert.deepEqual(contract.considered_document_ids, ['email-ref']);
    assert.equal(contract.documents[0]?.is_governing, false);
    assert.deepEqual(resolveDocumentTruthCategoryIds({ families }).contract_identity, []);
  });

  it('a signed contract keeps governing over a newer reference-only document', () => {
    const { families, contract } = contractFamily([
      doc({ id: 'signed', created_at: '2026-01-01T00:00:00.000Z' }),
      doc({ id: 'newer-ref', authority_status: 'reference_only', created_at: '2026-09-01T00:00:00.000Z' }),
    ]);
    assert.equal(contract?.governing_document_id, 'signed');
    assert.deepEqual(contract?.considered_document_ids, ['signed', 'newer-ref']);
    // The reference document is not a second contract-identity source.
    assert.deepEqual(resolveDocumentTruthCategoryIds({ families }).contract_identity, ['signed']);
  });

  it('several reference-only documents never produce a governing contract', () => {
    const { families, contract } = contractFamily([
      doc({ id: 'ref-a', authority_status: 'reference_only', created_at: '2026-02-01T00:00:00.000Z' }),
      doc({ id: 'ref-b', authority_status: 'reference_only', created_at: '2026-03-01T00:00:00.000Z',
        effective_date: '2026-03-01' }),
      doc({ id: 'ref-c', authority_status: 'reference_only', document_role: 'base_contract' }),
    ]);
    assert.equal(contract?.governing_document_id, null);
    assert.equal(contract?.considered_document_ids.length, 3);
    assert.deepEqual(resolveDocumentTruthCategoryIds({ families }).contract_identity, []);
  });

  // [V1 final closure, re-audit A-04/OD-1] Formerly "stays an amendment
  // contributor": the amends link re-added it to the amendment category, which
  // let it supply the NTE when the base had none. It stays a considered member
  // of the contract family (evidence) but is no longer an amendment source.
  it('reference-only amendment evidence is considered evidence, never an amendment source, and never governs', () => {
    const { families, contract } = contractFamily([
      doc({ id: 'base', created_at: '2026-01-01T00:00:00.000Z' }),
      doc({ id: 'amend-evidence', authority_status: 'reference_only', document_subtype: 'amendment',
        title: 'Agreement amendment correspondence', created_at: '2026-09-01T00:00:00.000Z' }),
    ], [rel('amend-evidence', 'base', 'amends')]);
    assert.equal(contract?.governing_document_id, 'base');
    assert.ok(contract?.considered_document_ids.includes('amend-evidence'));
    const categories = resolveDocumentTruthCategoryIds({ families, relationships: [rel('amend-evidence', 'base', 'amends')] });
    assert.deepEqual(categories.contract_identity, ['base']);
    assert.equal(categories.amendments.includes('amend-evidence'), false);
  });

  it('a reference-only amendment with no base contract does not govern', () => {
    const { contract } = contractFamily([
      doc({ id: 'amend-only', authority_status: 'reference_only', document_subtype: 'amendment' }),
    ]);
    assert.equal(contract?.governing_document_id, null);
  });

  // [V1 authority closure A-03] Formerly "an explicit operator override on a
  // reference-only document is preserved" (it governed). The independent audit
  // showed rank 1 is not an authorized, audited decision, so it now fails closed.
  it('an override flag with rank 1 does not make a reference-only document govern (A-03)', () => {
    const { contract } = contractFamily([
      doc({ id: 'signed', created_at: '2026-01-01T00:00:00.000Z' }),
      doc({ id: 'operator-chosen', authority_status: 'reference_only', operator_override_precedence: true,
        precedence_rank: 1 }),
    ]);
    assert.equal(contract?.governing_document_id, 'signed');
    assert.ok(contract?.considered_document_ids.includes('operator-chosen'));
  });

  // V1 integration: the document-precedence API's set_governing and manual
  // reorder flag EVERY family document operator_override_precedence=true
  // (chosen rank 1, the rest rank 2). That flag on a non-chosen reference-only
  // document is a side effect, not an operator authority decision about it.
  it('choosing another document as governing does not authorize a reference-only document (override side effect)', () => {
    const families = resolveDocumentPrecedence({ documents: [
      doc({ id: 'signed', operator_override_precedence: true, precedence_rank: 1, created_at: '2026-01-01T00:00:00.000Z' }),
      doc({ id: 'email-ref', authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 2 }),
    ] });
    const contract = families.find((family) => family.family === 'contract');
    assert.equal(contract?.governing_document_id, 'signed');
    assert.deepEqual(resolveDocumentTruthCategoryIds({ families }).contract_identity, ['signed']);
  });

  it('a later superseded governing contract does not hand authority to a side-effect-flagged reference document', () => {
    // set_authority_status('superseded') clears the override on that document only.
    const { contract } = contractFamily([
      doc({ id: 'signed', authority_status: 'superseded', operator_override_precedence: false, precedence_rank: null }),
      doc({ id: 'email-ref', authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 2 }),
    ]);
    assert.notEqual(contract?.governing_document_id, 'email-ref');
  });

  it('contract supersession is unchanged', () => {
    const relationships = [rel('replacement', 'original', 'supersedes')];
    const { contract } = contractFamily([
      doc({ id: 'original', authority_status: 'superseded', created_at: '2026-01-01T00:00:00.000Z' }),
      doc({ id: 'replacement', document_subtype: 'replacement_contract', created_at: '2026-04-01T00:00:00.000Z' }),
      doc({ id: 'ref', authority_status: 'reference_only', created_at: '2026-09-01T00:00:00.000Z' }),
    ], relationships);
    assert.equal(contract?.governing_document_id, 'replacement');
    assert.equal(contract?.governing_reason, 'supersedes_relationship');
  });

  it('superseded and archived documents lose to any active candidate (unchanged)', () => {
    for (const status of ['superseded', 'archived']) {
      const { contract } = contractFamily([
        doc({ id: 'inactive', authority_status: status, created_at: '2026-09-01T00:00:00.000Z',
          effective_date: '2026-09-01' }),
        doc({ id: 'active', created_at: '2026-01-01T00:00:00.000Z' }),
      ]);
      assert.equal(contract?.governing_document_id, 'active', status);
    }
  });

  // [OD-1 owner decision] Formerly a characterization that a lone superseded
  // or archived contract still resolved. It is now history, not current authority.
  it('a lone superseded or archived contract does not become the current governing source (OD-1)', () => {
    for (const status of ['superseded', 'archived']) {
      const { families, contract } = contractFamily([doc({ id: 'lone', authority_status: status })]);
      assert.equal(contract?.governing_document_id, null, status);
      assert.deepEqual(contract?.considered_document_ids, ['lone'], status);
      assert.equal(contract?.documents[0]?.authority_status, status);
      assert.deepEqual(resolveDocumentTruthCategoryIds({ families }).contract_identity, [], status);
    }
  });

  it('legacy documents without an authority status and draft contracts are unchanged', () => {
    assert.equal(contractFamily([doc({ id: 'legacy', authority_status: null })]).contract?.governing_document_id, 'legacy');
    assert.equal(contractFamily([doc({ id: 'draft', authority_status: 'draft' })]).contract?.governing_document_id, 'draft');
  });

  // [V1 authority remediation A-04] This was a characterization of the known
  // residual risk (a lone reference-only rate sheet governed its family). The
  // independent audit confirmed it as an authority defect: pricing now follows
  // the same rule; other families are unchanged.
  // [A-03 closure] Formerly "other families unchanged" (a lone reference-only
  // permit governed). Governing eligibility is now one shared predicate for
  // every family.
  it('a lone reference-only document governs no family (A-04, A-03)', () => {
    const families = resolveDocumentPrecedence({
      documents: [doc({ id: 'rates-ref', document_type: 'price_sheet', authority_status: 'reference_only' })],
    });
    assert.equal(families.find((family) => family.family === 'rate_sheet')?.governing_document_id ?? null, null);
    const permits = resolveDocumentPrecedence({
      documents: [doc({ id: 'permit-ref', document_type: 'permit', authority_status: 'reference_only' })],
    });
    assert.equal(permits.find((family) => family.family === 'permit')?.governing_document_id ?? null, null);
  });

  it('a supersedes relationship from another project does not elevate a reference document', () => {
    const { contract } = contractFamily([
      doc({ id: 'ref', authority_status: 'reference_only' }),
      doc({ id: 'signed', created_at: '2026-01-01T00:00:00.000Z' }),
    ], [rel('ref', 'signed', 'supersedes', 'other-project')]);
    assert.equal(contract?.governing_document_id, 'signed');
  });

  it('a reference-only document with its own supersedes relationship still cannot govern by ranking', () => {
    const { contract } = contractFamily([
      doc({ id: 'signed', created_at: '2026-01-01T00:00:00.000Z' }),
      doc({ id: 'ref', authority_status: 'reference_only' }),
    ], [rel('ref', 'signed', 'supersedes')]);
    assert.equal(contract?.governing_document_id, 'signed');
  });
});

describe('reference_only authority in legacy contract selection paths (F-2)', () => {
  it('Project Truth does not fall back to a lone reference-only contract document', () => {
    const sections = resolveCanonicalProjectTruthSections({
      documents: [{
        id: 'email-ref', title: 'Fw: Agreement Update', name: 'email-ref.pdf', project_id: PROJECT,
        document_type: 'contract', authority_status: 'reference_only', created_at: '2026-08-28T00:00:00.000Z',
      }],
    });
    const row = sections.flatMap((section) => section.rows).find((candidate) => candidate.key === 'governing_contract');
    assert.ok(row);
    assert.notEqual(row.value, 'Fw: Agreement Update');
  });

  it('Project Truth still uses a lone legacy contract document (unchanged)', () => {
    const sections = resolveCanonicalProjectTruthSections({
      documents: [{
        id: 'legacy', title: 'Signed Agreement', name: 'legacy.pdf', project_id: PROJECT,
        document_type: 'contract', created_at: '2026-01-01T00:00:00.000Z',
      }],
    });
    const row = sections.flatMap((section) => section.rows).find((candidate) => candidate.key === 'governing_contract');
    assert.equal(row?.value, 'Signed Agreement');
  });

  it('invoice intelligence does not treat a reference-only document as the linked contract', () => {
    const contractExtraction = {
      fields: { typed_fields: { nte_amount: 1500000, vendor_name: 'Acme Co' } },
      extraction: { text_preview: 'not to exceed $1,500,000' },
    };
    const build = (authority_status: string | null) => buildDocumentIntelligence({
      documentType: 'invoice', documentTitle: 'Invoice', documentName: 'invoice.pdf', projectName: 'P',
      extractionData: {
        fields: { typed_fields: { invoice_number: 'INV-1', vendor_name: 'Acme Co', current_amount_due: 500 } },
        extraction: { text_preview: '' },
      },
      relatedDocs: [{
        id: 'c-1', document_type: 'contract', name: 'c.pdf', title: 'C', extraction: contractExtraction,
        authority_status, governing_family: 'contract',
      }],
    }) as DocumentIntelligenceOutput;
    const reference = JSON.stringify(build('reference_only'));
    const active = JSON.stringify(build(null));
    assert.match(active, /"linked_contract_present":true/);
    assert.match(reference, /"linked_contract_present":false/);
  });
});
