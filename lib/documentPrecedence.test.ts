import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import {
  canonicalizeRelationshipType,
  contractCeilingDocumentIds,
  resolveContractCeilingSource,
  resolveDocumentPrecedence,
  resolveDuplicateDocumentIdsForAuthority,
  resolveDocumentTruthCategoryIds,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
} from './documentPrecedence';

describe('duplicate document relationship vocabulary', () => {
  const relationship = (
    source: string,
    target: string,
    type = 'duplicate_of',
  ): DocumentRelationshipRecord => ({
    id: `${source}:${type}:${target}`,
    project_id: 'project-1',
    source_document_id: source,
    target_document_id: target,
    relationship_type: type,
  });

  it('canonicalizes duplicate_of distinctly from legal and attachment relationships', () => {
    assert.equal(canonicalizeRelationshipType('duplicate_of'), 'duplicate_of');
    assert.notEqual(canonicalizeRelationshipType('duplicate_of'), canonicalizeRelationshipType('supersedes'));
    assert.notEqual(canonicalizeRelationshipType('duplicate_of'), canonicalizeRelationshipType('replaces'));
    assert.notEqual(canonicalizeRelationshipType('duplicate_of'), canonicalizeRelationshipType('attached_to'));
  });

  it('resolves directional duplicate sources deterministically and fails closed on malformed graphs', () => {
    const ordered = [relationship('doc-b', 'doc-a'), relationship('doc-c', 'doc-b')];
    const reversed = [...ordered].reverse();
    assert.deepEqual(
      resolveDuplicateDocumentIdsForAuthority(ordered, ['doc-c', 'doc-a', 'doc-b']),
      ['doc-b', 'doc-c'],
    );
    assert.deepEqual(
      resolveDuplicateDocumentIdsForAuthority(reversed, ['doc-b', 'doc-c', 'doc-a']),
      ['doc-b', 'doc-c'],
    );
    assert.deepEqual(
      resolveDuplicateDocumentIdsForAuthority([
        relationship('doc-b', 'doc-a'),
        relationship('doc-b', 'doc-c'),
      ], ['doc-a', 'doc-b', 'doc-c']),
      [],
    );
    assert.deepEqual(
      resolveDuplicateDocumentIdsForAuthority([
        relationship('doc-a', 'doc-b'),
        relationship('doc-b', 'doc-a'),
      ], ['doc-a', 'doc-b']),
      [],
    );
    assert.deepEqual(
      resolveDuplicateDocumentIdsForAuthority([relationship('doc-b', 'missing')], ['doc-a', 'doc-b']),
      [],
    );
    assert.deepEqual(
      resolveDuplicateDocumentIdsForAuthority([
        relationship('doc-b', 'doc-a'),
        relationship('doc-b', 'missing'),
      ], ['doc-a', 'doc-b']),
      [],
    );
  });

  it('keeps both records and provenance links visible while removing only the duplicate authority candidate', () => {
    const documents = [
      buildDocument({ id: 'contract', name: 'contract.pdf', document_subtype: 'base_contract' }),
      buildDocument({
        id: 'price-a',
        title: 'Price Sheet A',
        name: 'price-a.pdf',
        document_type: 'price sheet',
        document_subtype: 'pricing_schedule',
        created_at: '2026-03-01T00:00:00Z',
      }),
      buildDocument({
        id: 'price-b',
        title: 'Price Sheet B',
        name: 'price-b.pdf',
        document_type: 'price sheet',
        document_subtype: 'pricing_schedule',
        created_at: '2026-04-01T00:00:00Z',
      }),
    ];
    const relationships = [
      relationship('price-a', 'contract', 'attached_to'),
      relationship('price-b', 'contract', 'attached_to'),
      relationship('price-b', 'price-a'),
    ];
    const families = resolveDocumentPrecedence({ documents, relationships });
    const rateFamily = families.find((family) => family.family === 'rate_sheet');
    assert.ok(rateFamily);
    assert.deepEqual(rateFamily.documents.map((document) => document.id).sort(), ['price-a', 'price-b']);
    assert.equal(rateFamily.governing_document_id, 'price-a');
    assert.equal(rateFamily.governing_reason, 'duplicate_disposition');
    assert.match(rateFamily.governing_reason_detail ?? '', /explicit duplicate disposition/i);
    assert.ok(rateFamily.documents.find((document) => document.id === 'price-b')?.relationship_summary.some(
      (summary) => summary.includes('duplicate of Price Sheet A'),
    ));

    const categories = resolveDocumentTruthCategoryIds({ families, relationships });
    assert.ok(categories.pricing.includes('price-a'));
    assert.ok(!categories.pricing.includes('price-b'));

    const restoredFamilies = resolveDocumentPrecedence({
      documents,
      relationships: relationships.filter((candidate) => candidate.relationship_type !== 'duplicate_of'),
    });
    assert.equal(
      restoredFamilies.find((family) => family.family === 'rate_sheet')?.governing_document_id,
      'price-b',
    );
  });
});

function buildDocument(
  overrides: Partial<DocumentPrecedenceRecord> = {},
): DocumentPrecedenceRecord {
  return {
    id: 'doc-1',
    project_id: 'project-1',
    title: 'Master Contract',
    name: 'master-contract.pdf',
    document_type: 'contract',
    created_at: '2026-03-20T00:00:00Z',
    document_role: null,
    authority_status: 'active',
    effective_date: null,
    precedence_rank: null,
    operator_override_precedence: false,
    ...overrides,
  };
}

describe('resolveDocumentPrecedence', () => {
  it('keeps the base contract governing when an amendment is linked to it', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'Base Contract',
          name: 'base-contract.pdf',
          created_at: '2026-03-25T00:00:00Z',
          document_subtype: 'base_contract',
          effective_date: '2026-02-01',
        }),
        buildDocument({
          id: 'contract-amendment-1',
          title: 'Contract Amendment 1',
          name: 'contract-amendment-1.pdf',
          created_at: '2026-03-10T00:00:00Z',
          document_subtype: 'amendment',
          effective_date: '2026-03-15',
        }),
      ],
      relationships: [
        {
          id: 'relationship-1',
          project_id: 'project-1',
          source_document_id: 'contract-amendment-1',
          target_document_id: 'base-contract',
          relationship_type: 'amends',
        },
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'base-contract');
    assert.equal(contractFamily.governing_reason, 'role_priority');
    assert.equal(contractFamily.documents[0]?.resolved_subtype, 'base_contract');
  });

  it('respects operator override precedence before automatic ordering', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'Base Contract',
          name: 'base-contract.pdf',
          operator_override_precedence: true,
          precedence_rank: 0,
        }),
        buildDocument({
          id: 'contract-amendment-1',
          title: 'Contract Amendment 1',
          name: 'contract-amendment-1.pdf',
          operator_override_precedence: true,
          precedence_rank: 1,
        }),
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'base-contract');
    assert.equal(contractFamily.governing_reason, 'operator_override');
    assert.equal(contractFamily.has_operator_override, true);
  });

  it('uses explicit supersedes relationships before recency fallback', () => {
    const documents: DocumentPrecedenceRecord[] = [
      buildDocument({
        id: 'rate-sheet-a',
        title: 'Rate Sheet A',
        name: 'rate-sheet-a.xlsx',
        document_type: 'spreadsheet',
        created_at: '2026-03-24T00:00:00Z',
      }),
      buildDocument({
        id: 'rate-sheet-b',
        title: 'Rate Sheet B',
        name: 'rate-sheet-b.xlsx',
        document_type: 'spreadsheet',
        created_at: '2026-03-10T00:00:00Z',
      }),
    ];
    const relationships: DocumentRelationshipRecord[] = [
      {
        id: 'relationship-1',
        project_id: 'project-1',
        source_document_id: 'rate-sheet-b',
        target_document_id: 'rate-sheet-a',
        relationship_type: 'supersedes',
      },
    ];

    const families = resolveDocumentPrecedence({
      documents,
      relationships,
    });

    const rateSheetFamily = families.find((family) => family.family === 'rate_sheet');
    assert.ok(rateSheetFamily);
    assert.equal(rateSheetFamily.governing_document_id, 'rate-sheet-b');
    assert.equal(rateSheetFamily.governing_reason, 'supersedes_relationship');
    assert.match(rateSheetFamily.governing_reason_detail ?? '', /explicitly supersedes/i);
  });

  it('does not let an attached pricing schedule replace the base contract', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'MVSU Draft Contract',
          name: 'mvsu-contract.pdf',
          document_subtype: 'base_contract',
        }),
        buildDocument({
          id: 'exhibit-a',
          title: 'Exhibit A',
          name: 'exhibit-a.pdf',
          document_subtype: 'pricing_schedule',
        }),
      ],
      relationships: [
        {
          id: 'relationship-1',
          project_id: 'project-1',
          source_document_id: 'exhibit-a',
          target_document_id: 'base-contract',
          relationship_type: 'attached_to',
        },
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'base-contract');
  });

  it('routes explicit price sheet documents into pricing truth without an attachment relationship', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'Base Contract',
          name: 'base-contract.pdf',
          document_subtype: 'base_contract',
        }),
        buildDocument({
          id: 'declared-price-sheet',
          title: 'Declared Price Sheet',
          name: 'declared-price-sheet.pdf',
          document_type: 'price_sheet',
        }),
      ],
    });

    const truthCategoryDocumentIds = resolveDocumentTruthCategoryIds({ families });

    assert.ok(truthCategoryDocumentIds.pricing.includes('declared-price-sheet'));
    assert.ok(truthCategoryDocumentIds.contract_identity.includes('base-contract'));
  });

  it('does not let an attached contract exhibit become governing over its parent contract', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'MVSU Draft Contract',
          name: 'mvsu-contract.pdf',
          document_subtype: 'base_contract',
          created_at: '2026-03-10T00:00:00Z',
        }),
        buildDocument({
          id: 'exhibit-a',
          title: 'Exhibit A',
          name: 'exhibit-a.pdf',
          // Intentionally leave subtype unset so heuristics apply.
          document_subtype: null,
          created_at: '2026-04-10T00:00:00Z',
        }),
      ],
      relationships: [
        {
          id: 'relationship-1',
          project_id: 'project-1',
          source_document_id: 'exhibit-a',
          target_document_id: 'base-contract',
          relationship_type: 'attached_to',
        },
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'base-contract');
  });

  it('allows operator override to explicitly keep the base contract governing', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'MVSU Draft Contract',
          name: 'mvsu-contract.pdf',
          document_subtype: 'base_contract',
          operator_override_precedence: true,
          precedence_rank: 1,
        }),
        buildDocument({
          id: 'exhibit-a',
          title: 'Exhibit A',
          name: 'exhibit-a.pdf',
          operator_override_precedence: true,
          precedence_rank: 2,
        }),
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'base-contract');
    assert.equal(contractFamily.governing_reason, 'operator_override');
  });

  it('keeps the base contract governing when guidance supplements it', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'MVSU Draft Contract',
          name: 'mvsu-contract.pdf',
          document_subtype: 'base_contract',
          effective_date: '2026-02-01',
        }),
        buildDocument({
          id: 'federal-guidance',
          title: 'Federal Guidance',
          name: 'federal-guidance.pdf',
          document_subtype: 'compliance_requirements',
          effective_date: '2026-04-01',
        }),
      ],
      relationships: [
        {
          id: 'relationship-1',
          project_id: 'project-1',
          source_document_id: 'federal-guidance',
          target_document_id: 'base-contract',
          relationship_type: 'supplements',
        },
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'base-contract');
    assert.equal(contractFamily.governing_reason, 'role_priority');
  });

  it('retains cross-family relationship summaries for requirement-style documents outside governing families', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'MVSU Draft Contract',
          name: 'mvsu-contract.pdf',
          document_subtype: 'base_contract',
        }),
        buildDocument({
          id: 'federal-guidance',
          title: 'Federal Guidance Requirements',
          name: 'federal-guidance-requirements.pdf',
          document_type: 'Specification',
          document_subtype: null,
          document_role: null,
        }),
      ],
      relationships: [
        {
          id: 'relationship-1',
          project_id: 'project-1',
          source_document_id: 'federal-guidance',
          target_document_id: 'base-contract',
          relationship_type: 'supplements',
        },
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.deepEqual(contractFamily.documents[0]?.relationship_summary, [
      'Federal Guidance Requirements supplements this document',
    ]);
  });

  it('uses attached, supplemental, and amendment links for truth context without changing the governing contract', () => {
    const relationships: DocumentRelationshipRecord[] = [
      {
        id: 'relationship-1',
        project_id: 'project-1',
        source_document_id: 'exhibit-a',
        target_document_id: 'base-contract',
        relationship_type: 'attached_to',
      },
      {
        id: 'relationship-2',
        project_id: 'project-1',
        source_document_id: 'federal-guidance',
        target_document_id: 'base-contract',
        relationship_type: 'supplements',
      },
      {
        id: 'relationship-3',
        project_id: 'project-1',
        source_document_id: 'contract-amendment-1',
        target_document_id: 'base-contract',
        relationship_type: 'amends',
      },
    ];
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'MVSU Draft Contract',
          name: 'mvsu-contract.pdf',
          document_subtype: 'base_contract',
        }),
        buildDocument({
          id: 'exhibit-a',
          title: 'Exhibit A',
          name: 'exhibit-a.pdf',
          document_type: 'spreadsheet',
          document_role: 'rate_sheet',
          document_subtype: 'pricing_schedule',
        }),
        buildDocument({
          id: 'federal-guidance',
          title: 'Federal Guidance',
          name: 'federal-guidance.pdf',
          document_subtype: 'compliance_requirements',
        }),
        buildDocument({
          id: 'contract-amendment-1',
          title: 'Contract Amendment 1',
          name: 'contract-amendment-1.pdf',
          document_subtype: 'amendment',
        }),
      ],
      relationships,
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'base-contract');

    const truthCategoryIds = resolveDocumentTruthCategoryIds({
      families,
      relationships,
    });
    assert.deepEqual(truthCategoryIds.pricing.slice(0, 2), ['exhibit-a', 'base-contract']);
    assert.deepEqual(truthCategoryIds.compliance.slice(0, 2), ['federal-guidance', 'base-contract']);
    assert.deepEqual(truthCategoryIds.amendments.slice(0, 2), ['contract-amendment-1', 'base-contract']);
  });

  it('allows a replacement contract to govern after a supersedes relationship', () => {
    const families = resolveDocumentPrecedence({
      documents: [
        buildDocument({
          id: 'base-contract',
          title: 'Base Contract',
          name: 'base-contract.pdf',
          document_subtype: 'base_contract',
          effective_date: '2026-01-01',
        }),
        buildDocument({
          id: 'replacement-contract',
          title: 'Replacement Contract',
          name: 'replacement-contract.pdf',
          document_subtype: 'replacement_contract',
          effective_date: '2026-04-01',
        }),
      ],
      relationships: [
        {
          id: 'relationship-1',
          project_id: 'project-1',
          source_document_id: 'replacement-contract',
          target_document_id: 'base-contract',
          relationship_type: 'supersedes',
        },
      ],
    });

    const contractFamily = families.find((family) => family.family === 'contract');
    assert.ok(contractFamily);
    assert.equal(contractFamily.governing_document_id, 'replacement-contract');
    assert.equal(contractFamily.governing_reason, 'supersedes_relationship');
  });

  it('returns governing control to the base contract when a supersedes link is removed', () => {
    const documents: DocumentPrecedenceRecord[] = [
      buildDocument({
        id: 'base-contract',
        title: 'MVSU Draft Contract',
        name: 'mvsu-draft-contract.pdf',
        document_subtype: 'base_contract',
        effective_date: '2026-01-01',
      }),
      buildDocument({
        id: 'replacement-contract',
        title: 'Replacement Contract',
        name: 'replacement-contract.pdf',
        document_subtype: 'replacement_contract',
        effective_date: '2026-04-01',
      }),
    ];

    const withSupersedes = resolveDocumentPrecedence({
      documents,
      relationships: [
        {
          id: 'relationship-1',
          project_id: 'project-1',
          source_document_id: 'replacement-contract',
          target_document_id: 'base-contract',
          relationship_type: 'supersedes',
        },
      ],
    });
    const withoutSupersedes = resolveDocumentPrecedence({
      documents,
      relationships: [],
    });

    const supersedingFamily = withSupersedes.find((family) => family.family === 'contract');
    const restoredFamily = withoutSupersedes.find((family) => family.family === 'contract');
    assert.ok(supersedingFamily);
    assert.ok(restoredFamily);
    assert.equal(supersedingFamily.governing_document_id, 'replacement-contract');
    assert.equal(restoredFamily.governing_document_id, 'base-contract');
    assert.equal(restoredFamily.governing_reason, 'role_priority');
  });
});

describe('governing amendment ceiling precedence', () => {
  const base: DocumentPrecedenceRecord = {
    id: 'base', project_id: 'contracts', title: 'Executed Agreement', name: 'base.pdf',
    document_type: 'contract', document_subtype: 'base_contract',
    created_at: '2026-01-01', authority_status: 'active',
  };
  const amendment: DocumentPrecedenceRecord = {
    ...base, id: 'amendment', title: 'Executed Amendment', document_subtype: 'amendment',
    effective_date: '2026-02-01',
  };
  const other = { ...amendment, id: 'other', title: 'Second Executed Amendment' };
  const edge: DocumentRelationshipRecord = {
    id: 'amends-base', project_id: 'contracts', source_document_id: 'amendment',
    target_document_id: 'base', relationship_type: 'amends',
  };
  const sibling = { ...edge, id: 'other-amends-base', source_document_id: 'other' };
  const amounts = new Map([['base', 348560.75], ['amendment', 446321.50], ['other', 690357.13]]);
  const scope = (documents: DocumentPrecedenceRecord[], relationships: DocumentRelationshipRecord[]) => ({
    families: resolveDocumentPrecedence({ documents, relationships }), relationships,
  });
  const read = (id: string) => amounts.get(id) ?? null;

  it('limits amendment authority to eligible, directed amends links under the current agreement', () => {
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment], [edge]), read),
      { status: 'selected', documentId: 'amendment', value: 446321.50 });
    for (const [documents, relationships] of [
      [[base, amendment], []],
      [[base, amendment], [{ ...edge, relationship_type: 'supplements' }]],
      [[base, amendment], [{ ...edge, source_document_id: 'base', target_document_id: 'amendment' }]],
      [[base, amendment], [{ ...edge, project_id: 'foreign' }]],
      [[base, { ...amendment, project_id: 'foreign' }], [edge]],
      [[base, { ...amendment, authority_status: 'archived' }], [edge]],
      [[base, { ...amendment, authority_status: 'superseded' }], [edge]],
      [[base, { ...amendment, authority_status: 'draft', operator_override_precedence: true, precedence_rank: 1 }], [edge]],
    ] satisfies Array<[DocumentPrecedenceRecord[], DocumentRelationshipRecord[]]>) {
      const precedence = scope(documents, relationships);
      assert.deepEqual(contractCeilingDocumentIds(precedence), ['base']);
      assert.deepEqual(resolveContractCeilingSource(precedence, read),
        { status: 'selected', documentId: 'base', value: 348560.75 });
    }
  });

  it('holds an equal-evidence conflict regardless of upload dates and edge order', () => {
    const documents = [base, amendment, { ...other, created_at: '2026-05-01' }];
    for (const relationships of [[edge, sibling], [sibling, edge]]) {
      const precedence = scope(documents, relationships);
      assert.deepEqual(contractCeilingDocumentIds(precedence), ['amendment', 'other', 'base']);
      assert.deepEqual(resolveContractCeilingSource(precedence, read),
        { status: 'conflict', documentIds: ['amendment', 'other'] });
      // A sibling without a usable ceiling is eligible evidence, not another governing amount.
      assert.deepEqual(resolveContractCeilingSource(precedence, (id) => id === 'other' ? null : read(id)),
        { status: 'selected', documentId: 'amendment', value: 446321.50 });
    }
  });

  it('honors effective dates and manual ranks, then holds on retirement when a tie remains', () => {
    const ranked = { ...amendment, operator_override_precedence: true, precedence_rank: 1 };
    const rankedOther = { ...other, operator_override_precedence: true, precedence_rank: 2 };
    const relationships = [sibling, edge];
    assert.deepEqual(resolveContractCeilingSource(scope([base, ranked, rankedOther], relationships), read),
      { status: 'selected', documentId: 'amendment', value: 446321.50 });
    assert.deepEqual(resolveContractCeilingSource(scope([base, { ...ranked, precedence_rank: 3 }, rankedOther], relationships), read),
      { status: 'selected', documentId: 'other', value: 690357.13 });
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment, other], relationships), read),
      { status: 'conflict', documentIds: ['amendment', 'other'] });
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment, { ...other, effective_date: '2026-06-01' }], relationships), read),
      { status: 'selected', documentId: 'other', value: 690357.13 });
  });

  it('drops old amendments when the governing agreement changes', () => {
    const replacement = { ...base, id: 'replacement', name: 'replacement.pdf', document_subtype: 'replacement_contract' };
    const replaces = { ...edge, id: 'replaces-base', source_document_id: replacement.id, relationship_type: 'supersedes' };
    const precedence = scope([base, amendment, replacement], [edge, replaces]);
    assert.deepEqual(contractCeilingDocumentIds(precedence), ['replacement']);
    assert.deepEqual(resolveContractCeilingSource(precedence, read), { status: 'unavailable' });
  });
});

describe('governing amendment ceiling applicability (no replacement amount)', () => {
  const base: DocumentPrecedenceRecord = {
    id: 'base', project_id: 'contracts', title: 'Executed Agreement', name: 'base.pdf',
    document_type: 'contract', document_subtype: 'base_contract',
    created_at: '2026-01-01', authority_status: 'active',
  };
  const amendment: DocumentPrecedenceRecord = {
    ...base, id: 'amendment', title: 'Executed Amendment', document_subtype: 'amendment',
    created_at: '2026-02-01', effective_date: '2026-02-01',
  };
  const later: DocumentPrecedenceRecord = {
    ...amendment, id: 'later', title: 'Second Executed Amendment', created_at: '2026-03-01', effective_date: '2026-03-01',
  };
  const sibling: DocumentPrecedenceRecord = { ...amendment, id: 'sibling', title: 'Sibling Amendment' };
  const edge = (source: string, target = 'base', type = 'amends'): DocumentRelationshipRecord => ({
    id: source + '-' + target, project_id: 'contracts', source_document_id: source, target_document_id: target,
    relationship_type: type,
  });
  const provisional = (documentId: string) => ({
    documentId, publicationId: documentId + '-pub', generationId: documentId + '-gen', pageNumber: 1,
    sentence: 'The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.',
  });
  const scope = (documents: DocumentPrecedenceRecord[], relationships: DocumentRelationshipRecord[],
    qualified: string[] = ['amendment']) => ({
    families: resolveDocumentPrecedence({ documents, relationships }), relationships,
    ceilingQualifications: qualified.map(provisional),
  });
  const read = (amounts: Record<string, number>) => (id: string) => amounts[id] ?? null;

  it('holds the base ceiling as unresolved when the governing amendment qualifies it', () => {
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment], [edge('amendment')]), read({ base: 833640 })), {
      status: 'unresolved', documentId: 'base', value: 833640, qualifications: [provisional('amendment')],
    });
  });

  it('keeps the base when the qualifying document does not govern it', () => {
    const baseOnly = { status: 'selected', documentId: 'base', value: 833640 };
    for (const [documents, relationships] of [
      [[base], []],
      [[base, amendment], []],
      [[base, amendment], [edge('amendment', 'base', 'supplements')]],
      [[base, amendment], [edge('base', 'amendment')]],
      [[base, { ...amendment, authority_status: 'draft' }], [edge('amendment')]],
      [[base, { ...amendment, authority_status: 'reference_only' }], [edge('amendment')]],
      [[base, { ...amendment, authority_status: 'archived' }], [edge('amendment')]],
      [[base, { ...amendment, authority_status: 'superseded' }], [edge('amendment')]],
    ] as Array<[DocumentPrecedenceRecord[], DocumentRelationshipRecord[]]>) {
      assert.deepEqual(resolveContractCeilingSource(scope(documents, relationships), read({ base: 833640 })), baseOnly,
        JSON.stringify(relationships) + JSON.stringify(documents.map((d) => d.authority_status)));
    }
    // A qualification read from the base itself is the base's own A2 matter, not a governing amendment.
    assert.deepEqual(resolveContractCeilingSource(scope([base], [], ['base']), read({ base: 833640 })), baseOnly);
  });

  it('lets a replacement amount govern, and a later replacement resolve the qualification', () => {
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment], [edge('amendment')], []),
      read({ base: 833640, amendment: 918200 })), { status: 'selected', documentId: 'amendment', value: 918200 });
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment, later], [edge('amendment'), edge('later', 'amendment')]),
      read({ base: 833640, later: 905000 })), { status: 'selected', documentId: 'later', value: 905000 });
    // A qualifier above a numeric amendment holds that amendment's amount.
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment, later], [edge('amendment'), edge('later', 'amendment')], ['later']),
      read({ base: 833640, amendment: 918200 })), {
      status: 'unresolved', documentId: 'amendment', value: 918200, qualifications: [provisional('later')],
    });
  });

  it('reports a conflict, in either insertion order, when equal governing amendments disagree', () => {
    const documents = [base, amendment, sibling];
    for (const relationships of [[edge('amendment'), edge('sibling')], [edge('sibling'), edge('amendment')]]) {
      assert.deepEqual(resolveContractCeilingSource(scope(documents, relationships), read({ base: 833640, sibling: 910000 })),
        { status: 'conflict', documentIds: ['amendment', 'sibling'] });
      assert.deepEqual(resolveContractCeilingSource(scope([...documents].reverse(), relationships),
        read({ base: 833640, sibling: 910000 })), { status: 'conflict', documentIds: ['amendment', 'sibling'] });
    }
    // Two qualifiers at equal rank also stay unsettled.
    assert.equal(resolveContractCeilingSource(scope(documents, [edge('amendment'), edge('sibling')], ['amendment', 'sibling']),
      read({ base: 833640 })).status, 'conflict');
  });

  it('does not invent an amount when the base has none', () => {
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment], [edge('amendment')]), read({})), { status: 'unavailable' });
  });
});
