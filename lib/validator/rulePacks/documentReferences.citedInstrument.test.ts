import { describe, expect, it } from 'vitest';

import { citedInstrumentCandidates, type ReferencedAmendmentFinding } from '@/lib/relationshipProposalCandidates';
import { normalizeValidationFinding } from '@/lib/validator/findingSemantics';
import {
  CITED_INSTRUMENT_UNLINKED_RULE_ID,
  runDocumentReferenceRules,
} from '@/lib/validator/rulePacks/documentReferences';
import type { ProjectValidatorInput, ValidatorFindingResult } from '@/lib/validator/shared';

// FRI V1-12: the St. Louis change order (SHA 502f1b14…) p. 1 cites 90015-26;
// the Looks Great agreement (SHA 327f8241…) p. 1 states "PROJECT NO. EWA
// 90015-26". Synthetic text that mirrors both pages.
const BASE_P1 = 'LOOKS GREAT SERVICES OF MS, INC. THE CITY OF ST. LOUIS, BY AND THROUGH ITS PROJECT NO. EWA 90015-26 This agreement';
const CO_P1 = 'City of St. Louis Board of Public Service Change Order # 1 Project 90015-26 Looks Great Services of MS, Inc. '
  + 'Original 1,500,000.00 Change Order Amount 4,280,250.00 Revised 5,780,250.00';

type Doc = { id: string; name: string; contractor?: string };

function input(params: {
  documents: Doc[];
  contract: string[];
  pages: Record<string, Array<[number, string]>>;
  relationships?: Array<{ source: string; target: string; type: string }>;
}): ProjectValidatorInput {
  return {
    project: { id: 'p1', organization_id: 'o1', name: 'P', code: 'P' },
    documents: params.documents.map((document) => ({
      id: document.id, project_id: 'p1', organization_id: 'o1', title: null, name: document.name,
      document_type: null, created_at: '2026-01-01',
    })),
    precedenceFamilies: [],
    documentRelationships: (params.relationships ?? []).map((relationship) => ({
      project_id: 'p1', source_document_id: relationship.source, target_document_id: relationship.target,
      relationship_type: relationship.type,
    })),
    familyDocumentIds: { contract: params.contract, rate_sheet: [], permit: [], invoice: [], ticket_support: [] },
    governingDocumentIds: { contract: [], rate_sheet: [], permit: [], invoice: [], ticket_support: [] },
    truthCategoryDocumentIds: { contract_identity: [], pricing: [], compliance: [], amendments: [] },
    ruleStateByRuleId: new Map(),
    factsByDocumentId: new Map(params.documents.filter((document) => document.contractor).map((document) => [document.id, [{
      id: `${document.id}:contractor`, document_id: document.id, key: 'contractor_name', value: document.contractor,
      source: 'extracted', field_type: 'text', evidence: [],
    }]])),
    documentPageText: new Map(Object.entries(params.pages).map(([documentId, pages]) =>
      [documentId, pages.map(([page, text]) => ({ page, text }))])),
  } as unknown as ProjectValidatorInput;
}

const cited = (findings: ValidatorFindingResult[]) =>
  findings.filter((finding) => finding.rule_id === CITED_INSTRUMENT_UNLINKED_RULE_ID);

/** The persisted shape the proposal generator reads (rule → evidence rows). */
function asProposalFinding(finding: ValidatorFindingResult): ReferencedAmendmentFinding {
  return {
    checkKey: finding.check_key,
    subjectId: finding.subject_id,
    evidence: finding.evidence.map((entry) => ({
      documentId: entry.source_document_id, page: entry.source_page, matchedText: entry.field_value, fieldName: entry.field_name,
    })),
  };
}

const DOCUMENTS = [
  { id: 'base', name: 'Looks Great Contract - Executed 8.29.25.pdf', contractor: 'Looks Great Services of MS, Inc.' },
  { id: 'co', name: 'LooksGreat_EWA_90015-26_Change_Order.pdf', contractor: 'Looks Great Services of MS, Inc.' },
];
const proposalDocuments = DOCUMENTS.map((document) => ({ id: document.id, title: null, name: document.name }));

describe('SOURCES_CITED_INSTRUMENT_UNLINKED (FRI V1-12)', () => {
  it('cites both source pages, party consistency and an unstated effective date; advisory only', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: DOCUMENTS, contract: ['base', 'co'], pages: { base: [[1, BASE_P1]], co: [[1, CO_P1]] },
    })));
    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding!.subject_id).toBe('p1:instrument:co:cites:90015-26');
    const byField = Object.fromEntries(finding!.evidence.map((entry) => [entry.field_name, entry]));
    expect(byField.cited_identifier).toMatchObject({ source_document_id: 'co', source_page: 1 });
    expect(byField.cited_identifier!.field_value).toContain('90015-26');
    expect(byField.cited_instrument_target).toMatchObject({ source_document_id: 'base', source_page: 1 });
    expect(byField.cited_instrument_target!.field_value).toContain('PROJECT NO. EWA 90015-26');
    expect(byField.party_consistency!.field_value).toMatch(/^consistent:/);
    expect(byField.instrument_effective_date!.field_value).toBe('not stated');
    expect(normalizeValidationFinding(finding!).approval_gate_effect).toBe('informational');
  });

  it('becomes one non-authoritative amends proposal from the change order to the cited document', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: DOCUMENTS, contract: ['base', 'co'], pages: { base: [[1, BASE_P1]], co: [[1, CO_P1]] },
    })));
    const candidates = citedInstrumentCandidates({
      documents: proposalDocuments, relationships: [], findings: findings.map(asProposalFinding),
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      sourceDocumentId: 'co', targetDocumentId: 'base', relationshipType: 'amends', amendmentNumber: null,
      proposalKind: 'referenced_amendment_link', proposer: 'deterministic_b7_candidate',
    });
    expect(candidates[0]!.evidence.map((entry) => [entry.documentId, entry.page])).toEqual([['co', 1], ['base', 1]]);
    expect(candidates[0]!.rationale).toContain('90015-26');
    expect(candidates[0]!.rationale).toContain('Effective date: not stated');
    expect(candidates[0]!.rationale).toContain('does not make either document governing');
  });

  it('a tie between two documents stating the identifier is listed, never chosen', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: [...DOCUMENTS, { id: 'base2', name: 'Looks Great Contract copy.pdf' }],
      contract: ['base', 'base2', 'co'],
      pages: { base: [[1, BASE_P1]], base2: [[3, BASE_P1]], co: [[1, CO_P1]] },
    })));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.actual).toBe('not linked; 2 documents state 90015-26');
    expect(citedInstrumentCandidates({
      documents: [...proposalDocuments, { id: 'base2', title: null, name: 'copy.pdf' }], relationships: [],
      findings: findings.map(asProposalFinding),
    })).toEqual([]);
  });

  it('a contractor conflict raises the finding but proposes nothing', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: [DOCUMENTS[0]!, { ...DOCUMENTS[1]!, contractor: 'Monster Tree Service' }],
      contract: ['base', 'co'], pages: { base: [[1, BASE_P1]], co: [[1, CO_P1]] },
    })));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.actual).toContain('contractor differs');
    expect(citedInstrumentCandidates({ documents: proposalDocuments, relationships: [], findings: findings.map(asProposalFinding) }))
      .toEqual([]);
  });

  it('nothing for a linked instrument, a bare number in the base, or a non-instrument citing document', () => {
    const linked = cited(runDocumentReferenceRules(input({
      documents: DOCUMENTS, contract: ['base', 'co'], pages: { base: [[1, BASE_P1]], co: [[1, CO_P1]] },
      relationships: [{ source: 'co', target: 'base', type: 'amends' }],
    })));
    expect(linked).toEqual([]);
    const bare = cited(runDocumentReferenceRules(input({
      documents: DOCUMENTS, contract: ['base', 'co'], pages: { base: [[1, 'Agreement 90015-26 dated']], co: [[1, CO_P1]] },
    })));
    expect(bare).toEqual([]);
    const notInstrument = cited(runDocumentReferenceRules(input({
      documents: [DOCUMENTS[0]!, { id: 'inv', name: 'Invoice 7.pdf' }], contract: ['base'],
      pages: { base: [[1, BASE_P1]], inv: [[1, 'Billed under 90015-26']] },
    })));
    expect(notInstrument).toEqual([]);
  });

  it('a longer token containing the identifier is not a citation', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: DOCUMENTS, contract: ['base', 'co'],
      pages: { base: [[1, BASE_P1]], co: [[1, 'Change Order # 1 Project 90015-267 and 190015-26']] },
    })));
    expect(findings).toEqual([]);
  });
});

// TDOT: the SWC contract states "Contract No. 89633" (with SWC 820); each MOU
// cites it. Pinned synthetic text mirroring the preserved V1-12 pages.
const SWC_P1 = 'STATE OF TENNESSEE SWC 820 CONTRACT NO. 89633 between the State and Phillips and Jordan, Inc.';
const MOU_P1 = 'Memorandum of Understanding #4 under Contract No. 89633 for debris removal in Clay County';
const TDOT = [
  { id: 'swc', name: 'SWC 820 Debris Removal Contract.pdf', contractor: 'Phillips and Jordan, Inc.' },
  { id: 'mou-p', name: 'MOU 4 Phillips.pdf', contractor: 'Phillips and Jordan, Inc.' },
];

function withContractNumbers(base: ProjectValidatorInput, numbers: Record<string, string>): ProjectValidatorInput {
  const facts = new Map(base.factsByDocumentId);
  for (const [documentId, value] of Object.entries(numbers)) {
    facts.set(documentId, [...(facts.get(documentId) ?? []), {
      id: `${documentId}:contract_number`, document_id: documentId, key: 'contract_number', value,
      source: 'extracted', field_type: 'text', evidence: [],
    } as never]);
  }
  return { ...base, factsByDocumentId: facts };
}

describe('SOURCES_CITED_INSTRUMENT_UNLINKED: contractual authority and identity', () => {
  it('a memorandum of understanding citing the contract number becomes one amends proposal', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: TDOT, contract: ['swc', 'mou-p'], pages: { swc: [[1, SWC_P1]], 'mou-p': [[1, MOU_P1]] },
    })));
    expect(findings.map((finding) => finding.subject_id)).toEqual(['p1:instrument:mou-p:cites:89633']);
    expect(citedInstrumentCandidates({
      documents: TDOT.map((document) => ({ id: document.id, title: null, name: document.name })),
      relationships: [], findings: findings.map(asProposalFinding),
    })).toMatchObject([{ sourceDocumentId: 'mou-p', targetDocumentId: 'swc', relationshipType: 'amends' }]);
  });

  it('a second identifier the contract states is the same contract; an unstated one conflicts and proposes nothing', () => {
    const run = (mouNumber: string) => cited(runDocumentReferenceRules(withContractNumbers(input({
      documents: TDOT, contract: ['swc', 'mou-p'], pages: { swc: [[1, SWC_P1]], 'mou-p': [[1, MOU_P1]] },
    }), { swc: 'SWC 820', 'mou-p': mouNumber })));
    const consistent = run('89633');
    expect(consistent[0]!.actual).toBe('not linked');
    expect(consistent[0]!.evidence.find((entry) => entry.field_name === 'contract_number_consistency')!.field_value)
      .toBe('consistent: 89633 / SWC 820');

    const conflicting = run('77777');
    expect(conflicting[0]!.actual).toBe('not linked; contract number differs from the cited document');
    expect(citedInstrumentCandidates({
      documents: TDOT.map((document) => ({ id: document.id, title: null, name: document.name })),
      relationships: [], findings: conflicting.map(asProposalFinding),
    })).toEqual([]);
  });

  it('correspondence, proposals and minutes citing the contract are not instruments, and are not cited targets', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: [
        TDOT[0]!, TDOT[1]!,
        { id: 'email', name: 'RE_ MOU 4 amendment.pdf' },
        { id: 'draft', name: 'Proposed Amendment 2 Contract No. 89633.pdf' },
        { id: 'minutes', name: 'Board Minutes DRAFT.pdf' },
      ],
      contract: ['swc', 'mou-p', 'email', 'draft', 'minutes'],
      pages: {
        swc: [[1, SWC_P1]], 'mou-p': [[1, MOU_P1]],
        // Each repeats the labelled number; none is the contract being amended.
        email: [[1, 'Per Contract No. 89633 we propose a change']],
        draft: [[1, 'Amendment 2 to Contract No. 89633']],
        minutes: [[1, 'Item 17B: CPI increase under Contract No. 89633']],
      },
    })));
    expect(findings.map((finding) => finding.subject_id)).toEqual(['p1:instrument:mou-p:cites:89633']);
    expect(findings[0]!.actual).toBe('not linked');
  });

  it('an instrument citing a contract no project document states stays unresolved, with no proposal', () => {
    const findings = cited(runDocumentReferenceRules(input({
      documents: [{ id: 'base', name: 'Agreement.pdf' }, { id: 'co', name: 'Change Order 2.pdf' }],
      contract: ['base', 'co'],
      pages: { base: [[1, 'This agreement is made between the parties']], co: [[1, 'Change Order 2 to Contract No. 55512-A']] },
    })));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      subject_id: 'p1:instrument:co:cites-unresolved',
      actual: 'not linked; no project document states the cited identifier',
    });
    expect(citedInstrumentCandidates({
      documents: [{ id: 'base', title: null, name: 'Agreement.pdf' }, { id: 'co', title: null, name: 'Change Order 2.pdf' }],
      relationships: [], findings: findings.map(asProposalFinding),
    })).toEqual([]);
  });

  it('bounds identifier count and page text scanning in linear time on large unlinked corpora', () => {
    const baseText = Array.from({ length: 120 }, (_, idx) => `Contract No. EWA${String(10000 + idx)}-A`).join(' ');
    const noisyPage = `${'A1-B2-C3-D4-E5-F6-G7-H8-I9-J0 '.repeat(900)} reference EWA10042-A end`;
    const pages: Record<string, Array<[number, string]>> = {
      base: [[1, baseText]],
      co: Array.from({ length: 25 }, (_, idx) => [idx + 1, idx === 3 ? noisyPage : 'routine work description '.repeat(600)]),
    };
    const started = performance.now();
    const findings = cited(runDocumentReferenceRules(input({
      documents: DOCUMENTS,
      contract: ['base', 'co'],
      pages,
    })));
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(500);
    expect(findings.map((finding) => finding.subject_id)).toEqual(['p1:instrument:co:cites:EWA10042-A']);
  });
});
