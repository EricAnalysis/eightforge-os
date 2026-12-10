import { describe, expect, it } from 'vitest';

import { assessValueEvidence } from './claimSupport';
import { claimRoleForPipelineFact } from '@/lib/pipeline/claimEvidenceRoles';
import { extractNode } from '@/lib/pipeline/nodes/extractNode';
import { normalizeNode } from '@/lib/pipeline/nodes/normalizeNode';
import type { EvidenceObject } from '@/lib/extraction/types';

// Pinned synthetic equivalents of the ENG-1 contract date cases; the original
// contracts are not in Git.
const DOC = 'contract-date-claims';

function ev(id: string, text: string, label = 'Body'): EvidenceObject {
  return {
    id, kind: 'text', source_type: 'pdf', source_document_id: DOC, description: text, text,
    location: { page: 1, label }, confidence: 0.9, weak: false,
  };
}

function assess(key: string, value: string, evidence: EvidenceObject[]) {
  return assessValueEvidence({ documentId: DOC, value, evidence, role: claimRoleForPipelineFact('contract', key) });
}

describe('contract date claim roles (PR #319 date roles)', () => {
  it('never cites a bid opening date as the execution date', () => {
    const result = assess('executed_date', '2024-08-12', [ev('bid', 'Bid opening date: August 12, 2024 at 2:00 PM.')]);
    expect(result.supported).toEqual([]);
    expect(result.rejections.map((rejection) => rejection.reason)).toEqual(['other_date_role']);
    expect(result.diagnostic).toBe('evidence_semantically_insufficient');
  });

  it('cites the date where the execution role names it', () => {
    const result = assess('executed_date', '2024-08-12', [
      ev('bid', 'Bid opening date: August 12, 2024.'),
      ev('exec', 'This Agreement was executed on August 12, 2024 by the parties.'),
    ]);
    expect(result.supported.map((item) => item.id)).toEqual(['exec']);
  });

  it('requires a role label for the execution date', () => {
    const result = assess('executed_date', '2024-08-12', [ev('mail', 'Mailed August 12, 2024 to the county.')]);
    expect(result.rejections.map((rejection) => rejection.reason)).toEqual(['role_unproven']);
  });

  it('never cites a completion or award date as the expiration date', () => {
    const result = assess('expiration_date', '2025-03-01', [
      ev('done', 'Substantial completion date: March 1, 2025.'),
      ev('award', 'Date of award: March 1, 2025.'),
    ]);
    expect(result.rejections.map((rejection) => rejection.reason)).toEqual(['other_date_role', 'other_date_role']);
  });

  it('requires a source role for a direct term claim and accepts an explicit range endpoint', () => {
    expect(assess('term_start_date', '2024-08-12', [ev('t', 'Services begin August 12, 2024.')]).supported).toEqual([]);
    expect(assess('term_start_date', '2024-08-12', [ev('l', 'Letting date: August 12, 2024.')]).rejections[0]?.reason)
      .toBe('other_date_role');
    expect(assess('term_start_date', '2024-08-12', [
      ev('range', 'The agreement shall run from August 12, 2024 through August 12, 2025.'),
    ]).supported.map((item) => item.id)).toEqual(['range']);
  });

  it('withholds explicitly cited dates for a conditional or contradictory role', () => {
    const preferred = ev('preferred', 'Execution Date: August 12, 2024.');
    const apply = (evidence: EvidenceObject[]) => assessValueEvidence({
      documentId: DOC, value: '2024-08-12', evidence, preferredRefs: ['preferred'],
      role: claimRoleForPipelineFact('contract', 'executed_date'),
    });
    expect(apply([preferred, ev('second', 'Execution Date: August 13, 2024.')])).toMatchObject({
      supported: [], diagnostic: 'evidence_ambiguous_or_contradictory',
      rejections: [{ evidence_id: 'second', reason: 'contradictory_value', page: 1 }],
    });
    expect(apply([ev('preferred', 'Execution Date: August 12, 2024 subject to approval.')])).toMatchObject({
      supported: [], diagnostic: 'evidence_semantically_insufficient',
      rejections: [{ evidence_id: 'preferred', reason: 'conditional_date', page: 1 }],
    });
    expect(apply([ev('preferred', 'Award date: August 12, 2024.')]).supported).toEqual([]);
  });

  it('flows through the contract normalizer when role-resolved extraction cites no evidence', () => {
    const extracted = extractNode({
      documentId: DOC,
      documentType: 'contract',
      documentName: 'contract.pdf',
      documentTitle: 'Contract',
      projectName: null,
      extractionData: {
        fields: { typed_fields: { date_roles: [], contract_date: '2024-08-12' } },
        extraction: {
          text_preview: 'contract',
          content_layers_v1: { pdf: { evidence: [ev('bid', 'Bids due: August 12, 2024', 'Advertisement')] } },
        },
      },
      relatedDocs: [],
    });
    const executed = normalizeNode(extracted).primaryDocument.fact_map.executed_date!;
    expect(executed.value).toBeTruthy();
    expect(executed.evidence_refs).toEqual([]);
    expect(executed.evidence_rejections).toEqual([{ evidence_id: 'bid', reason: 'other_date_role', page: 1 }]);
    expect(executed.missing_source_context[0]).toContain('a date of another role');
  });
});
