import { describe, expect, it } from 'vitest';

import { contractSkill } from '@/lib/skills/contractSkill';
import type { NormalizedNodeDocument, SkillExecutionInput } from '@/lib/pipeline/types';

const document = (overrides: Partial<NormalizedNodeDocument>) => ({
  document_id: 'email-1',
  document_type: 'contract',
  document_name: 'ceiling increase.eml',
  document_title: null,
  family: 'contract',
  is_primary: true,
  extraction_data: null,
  typed_fields: {},
  structured_fields: {},
  section_signals: {},
  text_preview: '',
  evidence: [],
  gaps: [],
  confidence: 1,
  content_layers: null,
  extracted_record: {},
  facts: [],
  fact_map: {},
  ...overrides,
}) as unknown as NormalizedNodeDocument;

describe('correspondence that proposes a contract change (V1-13)', () => {
  it('becomes a human review decision and task, not a ceiling change', () => {
    const output = contractSkill.run({
      primaryDocument: document({
        gaps: [{
          id: 'email-1:gap:correspondence_amendment_unconfirmed',
          category: 'correspondence_amendment_unconfirmed',
          severity: 'critical',
          source: 'pipeline',
          message: 'proposes a contract change (amounts stated: $1.5 million)',
        }],
      }),
      relatedDocuments: [],
    } as unknown as SkillExecutionInput);

    const decision = output.decisions.find((entry) => entry.id === 'contract:correspondence_amendment_review');
    expect(decision).toBeDefined();
    expect(decision?.severity).toBe('warning');
    expect(output.actions.some((action) => action.id === 'task:correspondence_amendment_review')).toBe(true);
  });

  it('adds nothing for an ordinary contract', () => {
    const output = contractSkill.run({ primaryDocument: document({}), relatedDocuments: [] } as unknown as SkillExecutionInput);
    expect(output.decisions.some((entry) => entry.id === 'contract:correspondence_amendment_review')).toBe(false);
  });
});
