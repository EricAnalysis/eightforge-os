import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DocumentFact, DocumentFactOverrideHistoryItem } from '@/lib/documentIntelligenceViewModel';
import { comparableCorrectionValue, comparableFactValue, resolveCorrectionContinuity } from '@/lib/documentFactCorrectionContinuity';
import { missingExtractionGuidance } from '@/lib/missingExtractionGuidance';
import { buildDocumentFieldCorrectionHref } from '@/lib/documentNavigation';
import { FactEvidencePanel } from './FactEvidencePanel';

// Extraction human-resolution closure (2026-12-01): C-2, C-4, C-5 and Phase 4.
function fact(overrides: Partial<DocumentFact> = {}): DocumentFact {
  return {
    id: 'fact-ceiling', fieldKey: 'contract_ceiling', fieldLabel: 'Contract ceiling', valueType: 'currency', machineValue: 410000,
    machineDisplay: '$410,000', humanValue: null, humanDisplay: null, displayValue: '$410,000',
    displaySource: 'auto', reviewState: 'auto', statusLabel: 'auto', reviewStatus: null, reviewedBy: null,
    reviewedAt: null, reviewNotes: null, reviewHistory: [], overrideHistory: [], anchors: [], primaryAnchor: null,
    normalizationNotes: [], missingSourceContext: [], derivationKind: null, humanDefinedSchedule: false,
    relatedDecisionIds: [], relatedDecisionTitles: [],
    ...overrides,
  } as unknown as DocumentFact;
}

function correction(overrides: Partial<DocumentFactOverrideHistoryItem> = {}): DocumentFactOverrideHistoryItem {
  return {
    id: 'ov-1', fieldKey: 'contract_ceiling', valueJson: 450000, valueDisplay: '$450,000', rawValue: null,
    actionType: 'correct', displaySource: 'human_corrected', reason: 'Signed amendment', createdBy: 'u-1',
    createdAt: '2026-11-01T00:00:00Z', isActive: true, supersedesOverrideId: null, heldSourceBinding: null,
    ...overrides,
  } as DocumentFactOverrideHistoryItem;
}

const render = (f: DocumentFact) => renderToStaticMarkup(<FactEvidencePanel fact={f} activeAnchorId={null} onSelectAnchor={() => {}}
  onSaveFactOverride={async () => ({ ok: true })} onSaveFactReview={async () => ({ ok: true })} captureMode={null}
  canAttachAnchors={false} canMarkRateSchedule={false} onStartAnchorCapture={() => {}} onCancelAnchorCapture={() => {}} />);

describe('C-4: a correction held after a source change', () => {
  it('says it is held and not applied, why, and offers the existing re-approval behind an explicit check', () => {
    const html = render(fact({ overrideHistory: [correction({ isActive: false, heldSourceBinding: 'source_changed' })] }));
    expect(html).toContain('data-testid="correction-held"');
    expect(html).toContain('Correction held: not applied');
    expect(html).toContain('the correction is held and not applied');
    expect(html).toContain('Re-approve for current source');
    expect(html).toContain('I checked $450,000 against the current source file.');
    // Disabled until the operator confirms the check: nothing is restored automatically.
    expect(html).toMatch(/<button type="button" disabled=""[^>]*>Re-approve for current source<\/button>/);
    expect(html).not.toContain('Current correction');
  });
  it('offers no re-approval while the current source cannot be verified', () => {
    const html = render(fact({ overrideHistory: [correction({ isActive: false, heldSourceBinding: 'source_unavailable' })] }));
    expect(html).toContain('Correction held: not applied');
    expect(html).toContain('Reprocess the document');
    expect(html).not.toContain('Re-approve for current source');
  });
  it('keeps a superseded (not held) correction as plain history', () => {
    const html = render(fact({ overrideHistory: [correction({ isActive: false, heldSourceBinding: null })] }));
    expect(html).toContain('Last correction');
    expect(html).not.toContain('correction-held');
  });
});

describe('C-5: machine output that disagrees with a current correction', () => {
  it('shows both values, labels the correction as effective, and never replaces it', () => {
    const html = render(fact({ overrideHistory: [correction()] }));
    expect(html).toContain('Current correction');
    expect(html).toContain('data-testid="correction-disagreement"');
    expect(html).toContain('The machine extraction reads $410,000; your correction $450,000 stays effective');
  });
  it('reports nothing when the machine reading equals the correction', () => {
    const html = render(fact({ machineValue: 450000, machineDisplay: '$450,000', overrideHistory: [correction()] }));
    expect(html).toContain('Current correction');
    expect(html).not.toContain('correction-disagreement');
  });
  it('compares numbers by value, so formatting never invents a disagreement', () => {
    expect(comparableCorrectionValue('$1,250.00')).toBe(comparableCorrectionValue(1250));
    expect(comparableCorrectionValue(' Acme Co ')).toBe(comparableCorrectionValue('acme co'));
    expect(comparableCorrectionValue(null)).toBeNull();
    expect(resolveCorrectionContinuity(fact({ machineValue: null, machineDisplay: 'Missing', overrideHistory: [correction({ actionType: 'add' })] })))
      .toMatchObject({ kind: 'current', disagreement: null });
  });
});

describe('G-7: a date correction equal to the machine date is not a disagreement', () => {
  const dateFact = (machineValue: unknown, machineDisplay: string, valueJson: unknown, valueDisplay: string) => fact({
    id: 'fact-executed', fieldKey: 'executed_date', fieldLabel: 'Executed Date', valueType: 'date',
    machineValue, machineDisplay, displayValue: valueDisplay,
    overrideHistory: [correction({ fieldKey: 'executed_date', valueJson, valueDisplay })],
  });
  it('reads the long-form machine date as the same calendar date as the ISO correction', () => {
    const html = render(dateFact('March 1, 2026', '2026-03-01', '2026-03-01', '2026-03-01'));
    expect(html).toContain('Current correction');
    expect(html).not.toContain('correction-disagreement');
    expect(html).not.toContain('The machine extraction reads 2026-03-01; your correction 2026-03-01');
  });
  it('still raises a real date difference', () => {
    const html = render(dateFact('March 1, 2026', '2026-03-01', '2026-04-01', '2026-04-01'));
    expect(html).toContain('data-testid="correction-disagreement"');
    expect(html).toContain('The machine extraction reads 2026-03-01; your correction 2026-04-01 stays effective');
  });
  it('falls back to text for a date it cannot read deterministically, so a difference is never hidden', () => {
    expect(comparableFactValue('03/01/2026', 'date')).toBe(comparableCorrectionValue('03/01/2026'));
    expect(resolveCorrectionContinuity(dateFact('03/01/2026', '2026-03-01', '2026-03-01', '2026-03-01')))
      .toMatchObject({ kind: 'current', disagreement: { machineDisplay: '2026-03-01' } });
  });
  it('compares only date facts as dates', () => {
    expect(comparableFactValue('March 1, 2026', 'date')).toBe(comparableFactValue('2026-03-01T00:00:00Z', 'date'));
    expect(comparableFactValue('March 1, 2026', 'text')).not.toBe(comparableFactValue('2026-03-01', 'text'));
    expect(comparableFactValue('$1,250.00', 'currency')).toBe(comparableCorrectionValue(1250));
  });
});

describe('Phase 4: missing-extraction guidance', () => {
  it('explains a missing value with the recorded reasons and next steps, without claiming absence', () => {
    const html = render(fact({ machineValue: null, machineDisplay: 'Missing', displayValue: 'Missing',
      missingSourceContext: ['No contract ceiling phrase was found in the extracted text.'] }));
    expect(html).toContain('data-testid="missing-extraction-guidance"');
    expect(html).toContain('Why Contract ceiling is missing');
    expect(html).toContain('That does not mean the value is absent');
    expect(html).toContain('No contract ceiling phrase was found in the extracted text.');
    expect(html).toContain('use Add value');
    expect(html).toContain('the contract, or an amendment or change order that states the ceiling');
  });
  it('is not shown once a correction supplies the value', () => {
    const html = render(fact({ machineValue: null, machineDisplay: 'Missing', overrideHistory: [correction({ actionType: 'add' })] }));
    expect(html).not.toContain('missing-extraction-guidance');
  });
  it('says so when no reason was recorded, and never says "not in the document"', () => {
    const guidance = missingExtractionGuidance({ fieldKey: 'effective_date', fieldLabel: 'Effective date', missingSourceContext: [], anchorCount: 0 });
    expect(guidance.reasons).toEqual(['The extraction recorded no specific reason for this field.']);
    expect(guidance.inspected).toMatch(/Failure diagnostics/);
    expect(guidance.nextSteps.join(' ')).toMatch(/executed contract or the amendment that sets this date/);
    const all = [guidance.statement, ...guidance.reasons, guidance.inspected, ...guidance.nextSteps].join(' ');
    expect(all).not.toMatch(/not (in|on) (the|this) document|does not exist|was not found in (the|this) document/i);
    expect(guidance.statement).toMatch(/does not mean the value is absent/);
  });
});

describe('C-2: field correction links', () => {
  it('opens the document on the field with the correction action, in project context', () => {
    expect(buildDocumentFieldCorrectionHref('doc 1', 'nte_amount', 'p-1'))
      .toBe('/platform/documents/doc 1?source=project&projectId=p-1&fieldKey=nte_amount&action=manual_override');
    expect(buildDocumentFieldCorrectionHref('doc-1', 'effective_date'))
      .toBe('/platform/documents/doc-1?fieldKey=effective_date&action=manual_override');
  });
});

describe('C-2: a field link resolves aliases and never opens the editor on a fallback fact', () => {
  it('finds the page ceiling fact from the refusal key, and nothing for an unknown key', async () => {
    const { resolveRequestedFactId } = await import('./DocumentIntelligenceWorkspace');
    const facts = [{ id: 'f-date', fieldKey: 'effective_date' }, { id: 'f-ceiling', fieldKey: 'contract_ceiling' }];
    const model = { facts, factById: new Map(facts.map((f) => [f.id, f])), defaultFactId: 'f-date' } as never;
    expect(resolveRequestedFactId({ model, fieldKey: 'nte_amount' })).toBe('f-ceiling');
    expect(resolveRequestedFactId({ model, fieldKey: 'contract_ceiling' })).toBe('f-ceiling');
    expect(resolveRequestedFactId({ model, fieldKey: 'unknown_field' })).toBe('f-date');
    // The workspace's explicit-match check resolves with no default, so an unknown key opens no editor.
    const noDefault = { ...(model as object), defaultFactId: null } as never;
    expect(resolveRequestedFactId({ model: noDefault, fieldKey: 'unknown_field' })).toBeNull();
    // The workspace module pulls in the PDF viewer; its first import is slow under load.
  }, 30_000);
});

describe('D-2: the requested-fact check behind the operator note', () => {
  it('is true only for a fact the document lists, never for the fallback fact', async () => {
    const { isRequestedFactPresent } = await import('./DocumentIntelligenceWorkspace');
    const facts = [{ id: 'f-date', fieldKey: 'executed_date' }, { id: 'f-ceiling', fieldKey: 'contract_ceiling' }];
    const model = { facts, factById: new Map(facts.map((f) => [f.id, f])), defaultFactId: 'f-date' } as never;
    expect(isRequestedFactPresent({ model, fieldKey: 'nte_amount' })).toBe(true);
    expect(isRequestedFactPresent({ model, factId: 'f-ceiling' })).toBe(true);
    expect(isRequestedFactPresent({ model, fieldKey: 'contractor_name_source' })).toBe(false);
    expect(isRequestedFactPresent({ model, factId: 'missing-fact' })).toBe(false);
  }, 30_000);
});
