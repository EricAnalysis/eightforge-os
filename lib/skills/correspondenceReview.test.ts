import { describe, expect, it } from 'vitest';

import { decisionNode } from '@/lib/pipeline/nodes/decisionNode';
import { extractNode } from '@/lib/pipeline/nodes/extractNode';
import type { NormalizedNodeDocument, NormalizeNodeOutput } from '@/lib/pipeline/types';
import { CORRESPONDENCE_REVIEW_DECISION_ID, CORRESPONDENCE_REVIEW_TASK_ID } from '@/lib/skills/correspondenceReview';

// FRI V1-13: the Neenah correspondence (SHA 05907e6a…) proposes §3.1 at $1.5
// million. An ordinary upload produced the gap and zero decisions, and the
// forced contract review cited nothing. Synthetic text mirrors the shape only.
const QUOTE = 'We propose to increase the compensation in Section 3.1 to $1.5 million to cover roughly 100,000 CY through Aug 24.';
const TEXT = `From: city\n\n${QUOTE} Please confirm.`;
const START = TEXT.indexOf(QUOTE);
const extraction = {
  evidence_v1: { page_text: [{ page_number: 1, text: TEXT, source_method: 'email' }] },
  content_layers_v1: { email_observations_v1: {
    rule: 'email_observations@1',
    signals: [{ signal_id: 'sig-1', kind: 'possible_amendment', page_range: [START, START + QUOTE.length], quote: QUOTE,
      segment: { segment_id: null, depth: 0, claimed_from_domain: null } }],
    amendment_observations: [{ observation_id: 'obs-1', kind: 'proposed_compensation_change',
      proposal_signal_ids: ['sig-1'], acceptance_signal_ids: [], acceptance_request_signal_ids: [],
      referenced_sections: ['3.1'], stated_amounts: [{ expression: '$1.5 million' }], formal_instrument_pending: false,
      authority: 'unconfirmed_correspondence', canonical: false, governing: false, operator_review_required: true,
      missing_evidence: [] }],
  } },
};

const extracted = extractNode({
  documentId: 'email-1', documentType: null, documentName: 'Fw_ Agreement Update - Compensation.eml', documentTitle: null,
  projectName: null, extractionData: { extraction }, relatedDocs: [],
} as unknown as Parameters<typeof extractNode>[0]).primaryDocument;

describe('correspondence proposing a contract change (V1-13)', () => {
  it('the gap cites the proposing sentence, its range and section', () => {
    const gap = extracted.gaps.find((entry) => entry.category === 'correspondence_amendment_unconfirmed')!;
    expect(gap).toMatchObject({ page: 1, section: 'Section 3.1', nearby_text: QUOTE,
      evidence_refs: [`email_observations_v1:obs-1:sig-1@${START}-${START + QUOTE.length}`] });
  });

  it('an ordinary upload with no family skill still yields the cited review decision and task', () => {
    const primaryDocument = { ...extracted, family: 'other', fact_map: {}, facts: [] } as unknown as NormalizedNodeDocument;
    const output = decisionNode({ primaryDocument, relatedDocuments: [], evidence: primaryDocument.evidence } as unknown as NormalizeNodeOutput);
    const decision = output.decisions.find((entry) => entry.id === CORRESPONDENCE_REVIEW_DECISION_ID)!;
    expect(decision).toBeDefined();
    expect(decision.severity).toBe('warning');
    expect(decision.evidence_objects.map((entry) => entry.id)).toEqual(['email-1:legacy:text:1']);
    expect(decision.source_refs).toEqual([
      `email_observations_v1:obs-1:sig-1@${START}-${START + QUOTE.length}`, 'email-1:legacy:text:1',
    ]);
    expect(decision.observed_value).toBe(QUOTE);
    expect(decision.expected_location).toBe('Section 3.1 of the contract this message refers to');
    expect(output.actions.map((action) => action.id)).toContain(CORRESPONDENCE_REVIEW_TASK_ID);
  });

  it('names and cites the bound contract it would affect, without changing it', () => {
    const primaryDocument = { ...extracted, family: 'other', fact_map: {}, facts: [] } as unknown as NormalizedNodeDocument;
    const contract = { document_id: 'contract-1', document_title: 'Neenah Agreement', document_name: 'agreement.pdf',
      family: 'contract', fact_map: {}, facts: [], evidence: [], text_preview: '', gaps: [] } as unknown as NormalizedNodeDocument;
    const output = decisionNode({ primaryDocument, relatedDocuments: [contract], evidence: primaryDocument.evidence } as unknown as NormalizeNodeOutput);
    const decision = output.decisions.find((entry) => entry.id === CORRESPONDENCE_REVIEW_DECISION_ID)!;
    expect(decision.source_refs).toContain('xref:document:contract-1:fact:contract_ceiling');
    expect(decision.expected_location).toBe('Section 3.1 of Neenah Agreement');
    expect(decision.family).toBe('risk');
  });

  it('names the base contract, not its amendment, and names nothing when two contracts could be meant', () => {
    const primaryDocument = { ...extracted, family: 'other', fact_map: {}, facts: [] } as unknown as NormalizedNodeDocument;
    const contract = (id: string, title: string) => ({ document_id: id, document_title: title, document_name: `${id}.pdf`,
      document_type: 'contract', family: 'contract', fact_map: {}, facts: [], evidence: [], text_preview: '', gaps: [] }) as unknown as NormalizedNodeDocument;
    const decide = (related: NormalizedNodeDocument[]) => decisionNode({ primaryDocument, relatedDocuments: related,
      evidence: primaryDocument.evidence } as unknown as NormalizeNodeOutput).decisions
      .find((entry) => entry.id === CORRESPONDENCE_REVIEW_DECISION_ID)!;
    expect(decide([contract('base', 'Neenah Agreement'), contract('a1', 'Amendment No. 1')]).expected_location)
      .toBe('Section 3.1 of Neenah Agreement');
    const ambiguous = decide([contract('base', 'Neenah Agreement'), contract('other', 'Disposal Site Agreement')]);
    expect(ambiguous.expected_location).toBe('Section 3.1 of the contract this message refers to');
    expect((ambiguous.source_refs ?? []).some((ref) => ref.startsWith('xref:document:'))).toBe(false);
  });

  it('a document with no correspondence gap gets no review decision', () => {
    const primaryDocument = { ...extracted, gaps: [], family: 'other' } as unknown as NormalizedNodeDocument;
    expect(decisionNode({ primaryDocument, relatedDocuments: [], evidence: [] } as unknown as NormalizeNodeOutput).decisions)
      .toEqual([]);
  });
});
