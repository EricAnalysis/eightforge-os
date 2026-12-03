import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { loadFactsByFieldKeys, retrieveProjectTruth } from './retrieval';
import { buildAskResponse } from './answerBuilder';
import type { ClassifiedQuestion } from './types';
import { currentContractSummaryEvidence } from '@/lib/__fixtures__/storedSummaryEvidence';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';
import { resolveDocumentPrecedence } from '@/lib/documentPrecedence';
import { validationSummaryEvidenceSet } from '@/lib/validationSummarySource';

type TableResult = { data: unknown; error: null };

function createAdmin(tableData: Record<string, unknown[]> = {}) {
  return {
    from(table: string) {
      const chain = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        not() {
          return chain;
        },
        in() {
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        maybeSingle(): Promise<TableResult> {
          return Promise.resolve({
            data: tableData[table]?.[0] ?? null,
            error: null,
          });
        },
        then(resolve: (value: TableResult) => void) {
          return Promise.resolve({
            data: tableData[table] ?? [],
            error: null,
          }).then(resolve);
        },
      };
      return chain;
    },
  };
}

// V1 final closure: a human decision is current only while it is bound to
// its document's current source: documents.current_source_sha256, which the
// database maintains publication first.
const CURRENT_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const currentDocument = { id: 'doc-1', current_source_sha256: CURRENT_SHA, current_source_artifact_id: 'artifact-1' };

const vendorQuestion: ClassifiedQuestion = {
  intent: 'fact_question',
  confidence: 'high',
  keywords: ['vendor'],
  originalQuestion: 'Who is the vendor?',
};

describe('ask project retrieval', () => {
  const expiryQuestion: ClassifiedQuestion = {
    intent: 'fact_question', confidence: 'high', keywords: ['expiration', 'date'],
    originalQuestion: 'What is the expiration date?',
  };
  const conflictRows = [
    { id: 'a', document_id: 'doc-1', field_key: 'expiration_date', field_type: 'text', field_value_text: 'AUGUST 26, 2025', source: 'heuristic_extraction', status: 'active', confidence: 0.7, created_at: '2026-05-01T00:00:00Z' },
    { id: 'b', document_id: 'doc-1', field_key: 'expiration_date', field_type: 'date', field_value_date: '2022-01-29', source: 'evidence_v1', status: 'active', confidence: 0.85, created_at: '2026-05-01T00:00:00Z' },
  ];
  const project = { id: 'project-1', name: 'Debris Ops' };
  function retrieveConflict(rows: unknown[], extra: Record<string, unknown[]> = {}) {
    return retrieveProjectTruth({ admin: createAdmin({ document_extractions: rows, ...extra }) as never,
      question: expiryQuestion, projectId: project.id, orgId: 'org-1', project });
  }

  it('withholds conflicting extraction values and document-fact fallback in either order', async () => {
    const fallback = { document_facts: [{ id: 'fallback', document_id: 'doc-1', field_key: 'expiration_date', value_text: '2022-01-29' }] };
    const forward = await retrieveConflict(conflictRows, fallback);
    const reverse = await retrieveConflict([...conflictRows].reverse(), fallback);
    assert.deepEqual(forward.facts, []);
    assert.deepEqual(reverse.facts, []);
    assert.deepEqual(forward.factConflicts, reverse.factConflicts);
    assert.equal(forward.factConflicts?.[0]?.observations.length, 2);
    const response = buildAskResponse({ retrieval: forward, question: expiryQuestion, project, projectId: project.id, orgId: 'org-1' });
    assert.equal(response.conflict?.requiresReview, true);
    assert.match(response.answer, /No single effective value/);
    assert.doesNotMatch(response.answer, /strongest|2022-01-29|AUGUST 26/);
    assert.deepEqual(response.sources.map((source) => source.factId), ['a', 'b']);
  });

  it('deduplicates the same active value and ignores superseded observations', async () => {
    const safe = await retrieveConflict([
      conflictRows[0], { ...conflictRows[0], id: 'same', source: 'evidence_v1' },
      { ...conflictRows[1], status: 'superseded' },
    ]);
    assert.equal(safe.factConflicts?.length, 0);
    assert.equal(safe.facts.length, 1);
    assert.equal(safe.facts[0]?.value, 'AUGUST 26, 2025');
  });

  // V1 R-10: the operator value that resolves a conflict is a source-bound
  // correction (document_fact_overrides), never a review.
  const correction = { id: 'correction', document_id: 'doc-1', field_key: 'expiration_date', value_json: '2025-08-26', raw_value: '2025-08-26', created_at: '2026-05-02T00:00:00Z', is_active: true };
  const review = { id: 'review', document_id: 'doc-1', field_key: 'expiration_date', review_status: 'corrected', reviewed_value_json: '2025-08-26', reviewed_at: '2026-05-02T00:00:00Z' };

  it('allows a current source-bound correction to resolve the key', async () => {
    const resolved = await retrieveConflict(conflictRows, { documents: [currentDocument], document_fact_overrides: [{ ...correction, reviewed_source_sha256: CURRENT_SHA }] });
    assert.equal(resolved.factConflicts?.length, 0);
    assert.equal(resolved.facts.length, 1);
    assert.equal(resolved.facts[0]?.sourceKind, 'human_override');
    assert.equal(resolved.facts[0]?.value, '2025-08-26');
  });

  it('R-10: a current corrected review alone does not resolve the key, and is kept as history only', async () => {
    const held = await retrieveConflict(conflictRows, { documents: [currentDocument], document_fact_reviews: [{ ...review, reviewed_source_sha256: CURRENT_SHA }] });
    assert.equal(held.factConflicts?.length, 1);
    assert.equal(held.facts.length, 0);
  });

  it('R-10: a confirmation matching one side of a conflict does not select it', async () => {
    const held = await retrieveConflict(conflictRows, { documents: [currentDocument], document_fact_reviews: [{ ...review, review_status: 'confirmed', reviewed_value_json: '2022-01-29', reviewed_source_sha256: CURRENT_SHA }] });
    assert.equal(held.factConflicts?.length, 1);
    assert.equal(held.facts.length, 0);
  });

  it('holds a correction bound to a replaced source, an unbound correction, or one whose source cannot be read', async () => {
    for (const extra of [
      { documents: [currentDocument], document_fact_overrides: [{ ...correction, reviewed_source_sha256: 'b'.repeat(64) }] },
      { documents: [currentDocument], document_fact_overrides: [{ ...correction, reviewed_source_sha256: null }] },
      { documents: [], document_fact_overrides: [{ ...correction, reviewed_source_sha256: CURRENT_SHA }] },
    ]) {
      const held = await retrieveConflict(conflictRows, extra);
      assert.equal(held.factConflicts?.length, 1);
      assert.equal(held.facts.length, 0);
    }
  });

  it('binds a correction to the document\'s current source identity', async () => {
    const published = { ...currentDocument, current_source_sha256: 'c'.repeat(64) };
    const served = await retrieveConflict(conflictRows, { documents: [published], document_fact_overrides: [{ ...correction, reviewed_source_sha256: 'c'.repeat(64) }] });
    assert.equal(served.facts[0]?.sourceKind, 'human_override');
    const held = await retrieveConflict(conflictRows, { documents: [published], document_fact_overrides: [{ ...correction, reviewed_source_sha256: CURRENT_SHA }] });
    assert.equal(held.facts.length, 0);
  });

  it('refuses an incomplete bounded extraction read instead of selecting a value', async () => {
    await assert.rejects(retrieveConflict(Array.from({ length: 500 }, (_, index) => ({ ...conflictRows[0], id: `row-${index}` }))), /reached the read bound/);
  });

  it('preserves safe lineage ranking instead of reordering facts by their IDs', async () => {
    const retrieval = await retrieveProjectTruth({
      admin: createAdmin({ document_facts: [
        { id: 'z-rollup', document_id: 'doc-1', field_key: 'total_billed', label: 'Invoice amount', value_number: 100 },
        { id: 'a-contribution', document_id: 'doc-1', field_key: 'invoice_total', label: 'Invoice amount', value_number: 20 },
      ] }) as never,
      question: { intent: 'fact_question', confidence: 'high', keywords: ['invoice'], originalQuestion: 'Is this invoice ready?' },
      projectId: project.id, orgId: 'org-1', project,
    });
    assert.equal(retrieval.facts[0]?.id, 'z-rollup');
    assert.equal(retrieval.factConflicts?.length, 0);
  });

  it('does not authorize needs-review or null-valued reviews as a conflict resolution', async () => {
    for (const review of [
      { review_status: 'needs_review', reviewed_value_json: '2025-08-26' },
      { review_status: 'confirmed', reviewed_value_json: null },
    ]) {
      const unresolved = await retrieveConflict(conflictRows, { document_fact_reviews: [{ id: 'review', document_id: 'doc-1', field_key: 'expiration_date', ...review }] });
      assert.equal(unresolved.factConflicts?.length, 1);
      assert.equal(unresolved.facts.length, 0);
    }
  });
  it('ranks canonical document facts above stale document extraction rows', async () => {
    const retrieval = await retrieveProjectTruth({
      admin: createAdmin({
        document_facts: [
          {
            id: 'fact-1',
            document_id: 'doc-1',
            project_id: 'project-1',
            field_key: 'vendor_name',
            label: 'Vendor name',
            value_text: 'Corrected Vendor LLC',
            document_name: 'Invoice.pdf',
            confidence: 96,
            created_at: '2026-05-01T00:00:00Z',
          },
        ],
        document_extractions: [
          {
            id: 'extraction-1',
            document_id: 'doc-1',
            field_key: 'vendor_name',
            field_type: 'text',
            field_value_text: 'Stale Vendor Inc.',
            field_value_number: null,
            field_value_date: null,
            field_value_boolean: null,
            confidence: 0.72,
            created_at: '2026-04-01T00:00:00Z',
            documents: {
              id: 'doc-1',
              project_id: 'project-1',
              organization_id: 'org-1',
              title: 'Invoice',
              name: 'invoice.pdf',
            },
          },
        ],
      }) as never,
      question: vendorQuestion,
      projectId: 'project-1',
      orgId: 'org-1',
      project: {
        id: 'project-1',
        name: 'Debris Ops',
        validationStatus: null,
        validationSummary: null,
      },
    });

    assert.equal(retrieval.rawData.structuredFactsSource, 'document_facts');
    assert.equal(retrieval.facts[0]?.value, 'Corrected Vendor LLC');
    assert.equal(retrieval.facts[0]?.sourceKind, 'document_fact');
  });

  it('promotes reviewed or overridden extraction facts above raw machine values', async () => {
    const retrieval = await retrieveProjectTruth({
      admin: createAdmin({
        document_extractions: [
          {
            id: 'extraction-1',
            document_id: 'doc-1',
            field_key: 'vendor_name',
            field_type: 'text',
            field_value_text: 'Stale Vendor Inc.',
            field_value_number: null,
            field_value_date: null,
            field_value_boolean: null,
            confidence: 0.72,
            created_at: '2026-04-01T00:00:00Z',
            documents: {
              id: 'doc-1',
              project_id: 'project-1',
              organization_id: 'org-1',
              title: 'Invoice',
              name: 'invoice.pdf',
            },
          },
        ],
        document_fact_overrides: [
          {
            id: 'override-1',
            organization_id: 'org-1',
            document_id: 'doc-1',
            field_key: 'vendor_name',
            value_json: { value: 'Override Vendor LLC' },
            raw_value: 'Override Vendor LLC',
            action_type: 'correct',
            reason: 'Operator correction',
            created_by: 'user-1',
            created_at: '2026-05-02T00:00:00Z',
            is_active: true,
            supersedes_override_id: null,
            reviewed_source_sha256: CURRENT_SHA,
          },
        ],
        documents: [currentDocument],
        document_fact_reviews: [],
        document_fact_anchors: [
          {
            id: 'anchor-1',
            organization_id: 'org-1',
            document_id: 'doc-1',
            field_key: 'vendor_name',
            override_id: 'override-1',
            anchor_type: 'text',
            page_number: 2,
            snippet: 'Vendor: Override Vendor LLC',
            quote_text: 'Override Vendor LLC',
            rect_json: null,
            anchor_json: null,
            created_by: 'user-1',
            created_at: '2026-05-02T00:00:00Z',
            is_primary: true,
          },
        ],
      }) as never,
      question: vendorQuestion,
      projectId: 'project-1',
      orgId: 'org-1',
      project: {
        id: 'project-1',
        name: 'Debris Ops',
        validationStatus: null,
        validationSummary: null,
      },
    });

    assert.equal(retrieval.rawData.structuredFactsSource, 'document_facts');
    assert.equal(retrieval.facts[0]?.value, 'Override Vendor LLC');
    assert.equal(retrieval.facts[0]?.sourceKind, 'human_override');
    assert.equal(retrieval.facts[0]?.page, 2);
    assert.equal(retrieval.facts[0]?.anchorId, 'anchor-1');
  });
});

// V1 final closure (Codex G-01): Ask's stored project ceiling is current
// evidence only while the summary's contract is governing-eligible and on the
// source the summary's run read.
describe('G-01: Ask never offers an obsolete stored contract ceiling as the governing contract', () => {
  const B = 'b'.repeat(64);
  const ask = (summary: Record<string, unknown>, documentRow: Record<string, unknown> | null) => loadFactsByFieldKeys({
    admin: createAdmin({ documents: documentRow ? [documentRow] : [] }) as never,
    projectId: 'project-1', orgId: 'org-1', fieldKeys: ['nte_amount'],
    project: { id: 'project-1', name: 'Example', validationStatus: 'valid', validationSummary: summary } as never,
  });
  const ceilingFact = async (...args: Parameters<typeof ask>) =>
    (await ask(...args)).facts.find((fact) => fact.fieldKey === 'nte_amount' && fact.sourceKind === 'canonical_project_fact');

  it('the document moved to source B since the summary was computed: not served', async () => {
    const fact = await ceilingFact({ contract_document_id: 'old', nte_amount: 55555,
      source_identity: { version: 'validator_source_identity_v1', documents: { old: 'a'.repeat(64) } } },
    { id: 'old', current_source_sha256: B, authority_status: null });
    assert.equal(fact, undefined);
  });
  it('a summary without a source record (the Codex reproduction): not served', async () => {
    assert.equal(await ceilingFact({ contract_document_id: 'old', nte_amount: 55555 },
      { id: 'old', current_source_sha256: B, authority_status: null }), undefined);
  });
  it('an ineligible (reference-only) contract: not served even on its recorded source', async () => {
    assert.equal(await ceilingFact({ contract_document_id: 'old', nte_amount: 55555,
      source_identity: { version: 'validator_source_identity_v1', documents: { old: B } } },
    { id: 'old', current_source_sha256: B, authority_status: 'reference_only' }), undefined);
  });
  it('control: an eligible contract on the recorded source, with the current evidence set of its run, is served', async () => {
    const current = currentContractSummaryEvidence({ contractDocumentId: 'old', sha256: B });
    const fact = await ceilingFact({ contract_document_id: 'old', nte_amount: 55555,
      source_identity: current.source_identity, evidence_set: current.evidence_set }, current.documents[0]!);
    assert.equal(fact?.value, 55555);
  });
});

// V1 final authority acceptance (V1-A3, the acceptance audit's Ask winner
// fixture): eligibility and SHA are not enough; the summary's contract must
// still be the precedence resolver's winner, with the same contributors.
describe('V1-A3: Ask binds the stored ceiling to the current winning evidence', () => {
  const old = { id: 'old', title: 'Prior contract', name: 'prior.pdf', project_id: 'project-1',
    document_type: 'contract', document_subtype: 'base_contract', authority_status: 'active',
    created_at: '2026-10-01T00:00:00Z', current_source_sha256: 'a'.repeat(64), authority_revision: 'legacy:revision-old' };
  const next = { ...old, id: 'next', title: 'Selected replacement', name: 'next.pdf',
    created_at: '2026-11-01T00:00:00Z', current_source_sha256: 'b'.repeat(64), authority_revision: 'legacy:revision-next' };
  const ranked = (row: typeof old, rank: boolean) => ({ ...row, operator_override_precedence: rank, precedence_rank: rank ? 1 : null });
  // The summary a run wrote while `governor` won the family.
  const summaryFrom = (documents: Array<Record<string, unknown>>, governor: string) => ({
    contract_document_id: governor, nte_amount: 58800,
    source_identity: { version: 'validator_source_identity_v1',
      documents: Object.fromEntries(documents.map((row) => [row.id as string, row.current_source_sha256 as string])) },
    evidence_set: validationSummaryEvidenceSet({
      precedenceFamilies: resolveDocumentPrecedence({ documents: documents as never, relationships: [] }), relationships: [],
      contributors: { nte_amount: governor, contract_ceiling_type: null, contract_document_id: governor },
      documents: documents as never }),
  });
  const storedCeiling = async (summary: Record<string, unknown>, documents: Array<Record<string, unknown>>) =>
    (await loadFactsByFieldKeys({
      admin: createAdmin({ documents, document_relationships: [] }) as never, projectId: 'project-1', orgId: 'org-1',
      fieldKeys: ['nte_amount'],
      project: { id: 'project-1', name: 'Synthetic governed project', validationStatus: 'valid', validationSummary: summary } as never,
    })).facts.find((fact) => fact.fieldKey === 'nte_amount' && fact.sourceKind === 'canonical_project_fact');

  it('the ceiling of a still-eligible former governor is held after an explicit new selection', async () => {
    const before = [ranked(old, true), next];
    const winner = resolveDocumentPrecedence({ documents: before as never, relationships: [] })
      .find((family) => family.family === 'contract')?.governing_document_id;
    assert.equal(winner, 'old');
    assert.equal(await storedCeiling(summaryFrom(before, 'old'), [old, ranked(next, true)]), undefined);
  });
  it('a rank retirement that changes the winner holds the ceiling', async () => {
    // The ranked contract is the older upload: once its rank is retired, recency picks the other one.
    const earlier = { ...next, created_at: '2026-09-01T00:00:00Z' };
    const before = [old, ranked(earlier, true)];
    assert.equal(resolveDocumentPrecedence({ documents: before as never, relationships: [] })
      .find((family) => family.family === 'contract')?.governing_document_id, 'next');
    assert.equal(resolveDocumentPrecedence({ documents: [old, earlier] as never, relationships: [] })
      .find((family) => family.family === 'contract')?.governing_document_id, 'old');
    assert.equal(await storedCeiling(summaryFrom(before, 'next'), [old, earlier]), undefined);
  });
  it('the audit reproduction (a summary with no evidence set) is held', async () => {
    assert.equal(await storedCeiling({ contract_document_id: old.id, nte_amount: 58800,
      source_identity: { version: 'validator_source_identity_v1', documents: { old: old.current_source_sha256 } } },
    [old, ranked(next, true)]), undefined);
  });
  it('control: the same winner on the same evidence serves the stored ceiling', async () => {
    const documents = [old, ranked(next, true)];
    assert.equal((await storedCeiling(summaryFrom(documents, 'next'), documents))?.value, 58800);
  });
});

it('Ask and Project Truth agree through a same-byte authority revision change', async () => {
  const first = currentContractSummaryEvidence({ contractDocumentId: 'contract', sha256: CURRENT_SHA });
  const revised = currentContractSummaryEvidence({ contractDocumentId: 'contract', sha256: CURRENT_SHA,
    authorityRevision: 'legacy:revision-2' });
  const envelope = (evidence: typeof first, value: number) => ({
    contract_document_id: 'contract', nte_amount: value,
    source_identity: evidence.source_identity, evidence_set: evidence.evidence_set,
  });
  for (const [evidence, summary, expected] of [
    [first, envelope(first, 410000), 410000],
    [revised, envelope(first, 410000), null],
    [revised, envelope(revised, 390000), 390000],
  ] as const) {
    const question = await loadFactsByFieldKeys({
      admin: createAdmin({ documents: evidence.documents }) as never,
      orgId: 'org-1', projectId: 'project-1', fieldKeys: ['nte_amount'],
      project: { id: 'project-1', name: 'Concrete services', validationStatus: 'valid', validationSummary: summary } as never,
    });
    const asked = question.facts.find((fact) => fact.fieldKey === 'nte_amount' && fact.sourceKind === 'canonical_project_fact');
    const truth = resolveCanonicalProjectTruthSections({
      documents: evidence.documents, documentRelationships: [], validationSummary: summary, servingMode: 'legacy',
    }).find((section) => section.key === 'contract')?.rows.find((row) => row.key === 'contract_ceiling');
    assert.equal(asked?.value ?? null, expected);
    if (expected === null) assert.notEqual(truth?.state, 'resolved');
    else assert.equal(truth?.value, '$' + expected.toLocaleString('en-US'));
  }
});
