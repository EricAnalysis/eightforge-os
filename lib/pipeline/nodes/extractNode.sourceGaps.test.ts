import { describe, expect, it } from 'vitest';

import { extractNode } from '@/lib/pipeline/nodes/extractNode';

const run = (extraction: Record<string, unknown>) => extractNode({
  documentId: 'doc-1', documentType: 'contract', documentName: 'update.eml', documentTitle: null,
  projectName: null, extractionData: { extraction }, relatedDocs: [],
} as unknown as Parameters<typeof extractNode>[0]).primaryDocument.gaps.map((gap) => gap.category);

describe('sources that establish nothing say so', () => {
  it('reports a format that was not read', () => {
    expect(run({ mode: 'binary_fallback' })).toContain('format_not_read');
  });

  it('reports a correspondence amendment as unconfirmed', () => {
    expect(run({ content_layers_v1: { email_observations_v1: { amendment_observations: [{ stated_amounts: [] }] } } }))
      .toContain('correspondence_amendment_unconfirmed');
  });
});
