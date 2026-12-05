import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DocumentFact } from '@/lib/documentIntelligenceViewModel';
import { correctionPreview, FactEvidencePanel, parseOverrideValue } from './FactEvidencePanel';

// V1 R-9 (owner decision): Correct value records the existing source-bound
// correction; Override authority is Document precedence, not a fact write; a
// review never reads as the effective value.
function fact(overrides: Partial<DocumentFact> = {}): DocumentFact {
  return {
    id: 'fact-ceiling', fieldKey: 'contract_ceiling', valueType: 'currency', machineValue: 410000,
    machineDisplay: '$410,000', humanValue: null, humanDisplay: null, displayValue: '$410,000',
    displaySource: 'auto', reviewState: 'auto', statusLabel: 'auto', reviewStatus: null, reviewedBy: null,
    reviewedAt: null, reviewNotes: null, reviewHistory: [], overrideHistory: [], anchors: [], primaryAnchor: null,
    normalizationNotes: [], missingSourceContext: [], derivationKind: null, humanDefinedSchedule: false,
    relatedDecisionIds: [], relatedDecisionTitles: [],
    ...overrides,
  } as unknown as DocumentFact;
}

const render = (f: DocumentFact, authorityHref: string | null = '/platform/projects/p?activeTab=documents#project-documents') =>
  renderToStaticMarkup(<FactEvidencePanel fact={f} activeAnchorId={null} onSelectAnchor={() => {}}
    onSaveFactOverride={async () => ({ ok: true })} onSaveFactReview={async () => ({ ok: true })} captureMode={null}
    canAttachAnchors={false} canMarkRateSchedule={false} onStartAnchorCapture={() => {}} onCancelAnchorCapture={() => {}}
    authorityHref={authorityHref} />);

describe('fact actions are four distinct operations (R-9)', () => {
  it('labels Confirm value, Needs Review, Correct value and Override authority', () => {
    const html = render(fact());
    for (const label of ['Confirm value', 'Needs Review', 'Correct value', 'Override authority']) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect(html).toContain('Correct value records a source-bound correction that Project Truth and validation use');
    expect(html).not.toContain('Save corrected review');
    expect(html).not.toContain('>Correct</button>');
    expect(html).not.toContain('>Override</button>');
  });
  it('offers Add value and Confirm missing when the machine value is missing', () => {
    const html = render(fact({ machineValue: null, machineDisplay: 'Missing', displayValue: 'Missing' }));
    expect(html).toContain('>Add value</button>');
    expect(html).toContain('>Confirm missing</button>');
  });
  it('shows a review recorded for the ceiling as an unapplied note, never as the value', () => {
    const html = render(fact({ unappliedReviewDisplay: '$900,000', reviewStatus: 'corrected' }));
    expect(html).toContain('data-testid="unapplied-review-note"');
    expect(html).toContain('A review recorded $900,000 for this fact');
    expect(html).toContain('Use Correct value to record it as a source-bound correction');
  });
});

describe('correction input and preview (R-9)', () => {
  const ceiling = fact();
  it('normalizes a well-formed amount for the preview', () => {
    expect(correctionPreview(ceiling, '$410,000.00')).toEqual({ ok: true, display: '$410,000.00', value: 410000, magnitudeWarning: false });
    expect(correctionPreview(ceiling, '450000')).toMatchObject({ ok: true, display: '$450,000.00', value: 450000 });
  });
  it('refuses malformed amounts, including an appended edit with grouping commas', () => {
    for (const input of ['$410,000410000', '4,10,000', '410000.555', '41O000', '$', '410 000 000', '1,2345']) {
      expect(parseOverrideValue(ceiling, input).ok, input).toBe(false);
    }
  });
  it('flags a 10x or larger difference from the extracted value', () => {
    expect(correctionPreview(ceiling, '410000410000')).toMatchObject({ ok: true, magnitudeWarning: true });
    expect(correctionPreview(ceiling, '41000')).toMatchObject({ ok: true, magnitudeWarning: true });
    expect(correctionPreview(ceiling, '833640')).toMatchObject({ ok: true, magnitudeWarning: false });
  });
  it('has no magnitude baseline when nothing was extracted', () => {
    expect(correctionPreview(fact({ machineValue: null, machineDisplay: 'Missing' }), '560000'))
      .toMatchObject({ ok: true, magnitudeWarning: false });
  });
});

describe('D-3: date corrections use the calendar-date form the server accepts', () => {
  const dateFact = (machineValue: unknown) => fact({
    id: 'fact-date', fieldKey: 'executed_date', valueType: 'date', machineValue, machineDisplay: String(machineValue),
  });

  it('prefills the date editor in ISO form, or empty when the value is not deterministically a date', async () => {
    const { isoDatePrefill } = await import('./FactEvidencePanel');
    expect(isoDatePrefill('March 1, 2026')).toBe('2026-03-01');
    expect(isoDatePrefill('Sept. 30, 2026')).toBe('');
    expect(isoDatePrefill('September 30 2026')).toBe('2026-09-30');
    expect(isoDatePrefill('2027-02-28')).toBe('2027-02-28');
    expect(isoDatePrefill('2027-02-28T00:00:00Z')).toBe('2027-02-28');
    expect(isoDatePrefill('February 30, 2026')).toBe('');
    expect(isoDatePrefill('03/01/2026')).toBe('');
    expect(isoDatePrefill(20260301)).toBe('');
  });

  it('refuses a non-ISO date in the editor rather than at the server', () => {
    expect(parseOverrideValue(dateFact('March 1, 2026'), 'March 1, 2026'))
      .toEqual({ ok: false, error: 'Pick a calendar date (YYYY-MM-DD)' });
    expect(parseOverrideValue(dateFact('March 1, 2026'), '2026-02-30').ok).toBe(false);
    expect(correctionPreview(dateFact('March 1, 2026'), '2026-03-01'))
      .toMatchObject({ ok: true, display: '2026-03-01', value: '2026-03-01' });
  });
});
