import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { A2EvidenceReviewPanel } from '@/components/projects/A2EvidenceReviewPanel';
import type { CanonicalProjectGovernedAuthorityInput } from '@/lib/projectFacts';

function authority(): CanonicalProjectGovernedAuthorityInput {
  return {
    rateAuthority: { state: 'nonserving', governingRows: 0, verifiedScopedRows: 0,
      reviewRequiredRows: 0, incompleteDocumentIds: [] },
    completeness: { state: 'incomplete', reasons: ['document_partial:doc-1', 'required_source_missing:contract'],
      counts: { documents: 1, contributing: 1, complete: 0, partial: 1, unproven: 0,
        nonserving: 0, duplicates: 0, verifiedFacts: 1, withheldFacts: 1 } },
    documents: [{ documentId: 'doc-1', status: 'evidence_qualified_partial', coverage: 'partial',
      inventory: { state: 'incomplete', candidateCount: 2, eligibleCount: 1 },
      publicationId: 'pub-1', generationId: 'gen-1', sourceSha256: 'a'.repeat(64),
      duplicateOfDocumentId: null, coverageSource: 'a2_normalization', facts: [],
      withheld: [{ documentId: 'doc-1', fieldKey: 'contract_date', candidateOrdinal: 1,
        verdict: 'pending', reason: 'claim_role_unproven' }] }],
  };
}

describe('A2 evidence review explanation', () => {
  it('shows missing sources, withheld reasons and the scoped source review path without serving facts', () => {
    const html = renderToStaticMarkup(<A2EvidenceReviewPanel authority={authority()} documentNames={{ 'doc-1': 'Reviewed contract' }} />);
    expect(html).toContain('Reviewed contract: partial');
    expect(html).toContain('Required contract source is missing');
    expect(html).toContain('1 of 2 candidates verified');
    expect(html).toContain('contract date: The source does not establish this field');
    expect(html).toContain('/platform/documents/doc-1');
    expect(html).toContain('does not itself complete A2');
  });

  it('does not show an incomplete warning for complete authority', () => {
    const complete = authority();
    expect(renderToStaticMarkup(<A2EvidenceReviewPanel authority={{ ...complete,
      completeness: { ...complete.completeness, state: 'complete', reasons: [] } }} />)).toBe('');
  });
});
