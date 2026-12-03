import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DocumentFact } from '@/lib/documentIntelligenceViewModel';
import type { DocumentInvestigationResult } from '@/lib/documentInvestigation';
import { canPrefillInvestigationCandidate, FactEvidencePanel } from './FactEvidencePanel';

function fact(overrides: Partial<DocumentFact> = {}): DocumentFact {
  return {
    id: 'fact-date', documentId: 'doc-1', fieldKey: 'effective_date', fieldLabel: 'Effective date',
    valueType: 'date', machineValue: null, machineDisplay: 'Missing', humanValue: null,
    humanDisplay: null, displayValue: 'Missing', displaySource: 'auto', reviewState: 'missing',
    statusLabel: 'missing', reviewStatus: null, reviewedBy: null, reviewedAt: null,
    reviewNotes: null, reviewHistory: [], overrideHistory: [], anchors: [], primaryAnchor: null,
    normalizationNotes: [], missingSourceContext: [], derivationKind: null, humanDefinedSchedule: false,
    relatedDecisionIds: [], relatedDecisionTitles: [],
    ...overrides,
  } as unknown as DocumentFact;
}

const candidate = { value: '2026-03-01', documentId: 'doc-1', pageNumber: 2,
  excerpt: 'Effective Date: March 1, 2026', explanation: 'The date is labeled.' };

function result(overrides: Partial<DocumentInvestigationResult> = {}): DocumentInvestigationResult {
  return {
    status: 'FOUND_CANDIDATE', fieldKey: 'effective_date', candidates: [candidate],
    explanation: 'Source evidence supports a candidate.', recommendedAction: 'open_correction_editor',
    coverage: { inspectedPages: [1, 2], limitations: null }, sourceSha256: 'a'.repeat(64),
    sourceArtifactId: null, sourceIsCurrent: true, ...overrides,
  };
}

function render(projectId: string | null): string {
  return renderToStaticMarkup(<FactEvidencePanel fact={fact()} projectId={projectId} activeAnchorId={null}
    onSelectAnchor={() => {}} onSaveFactOverride={async () => ({ ok: true })}
    onSaveFactReview={async () => ({ ok: true })} captureMode={null} canAttachAnchors={false}
    canMarkRateSchedule={false} onStartAnchorCapture={() => {}} onCancelAnchorCapture={() => {}} />);
}

describe('ForgeWing extraction investigation entry point', () => {
  it('offers a contextual action only in project context and preserves manual correction', () => {
    const inProject = render('project-1');
    expect(inProject).toContain('Ask ForgeWing to investigate');
    expect(inProject).toContain('Add value');
    expect(inProject).toContain('Confirm missing');
    expect(render(null)).not.toContain('Ask ForgeWing to investigate');
  });

  it('permits editor prefill only for a valid candidate on the current document generation', () => {
    const selected = fact();
    expect(canPrefillInvestigationCandidate(result(), candidate, selected)).toBe(true);
    expect(canPrefillInvestigationCandidate(result({ sourceIsCurrent: false }), candidate, selected)).toBe(false);
    expect(canPrefillInvestigationCandidate(result({ status: 'CONFLICTING_EVIDENCE' }), candidate, selected)).toBe(false);
    expect(canPrefillInvestigationCandidate(result({ status: 'CONFIRMED_EXISTING' }), candidate, selected)).toBe(false);
    expect(canPrefillInvestigationCandidate(result({ fieldKey: 'contract_ceiling' }), candidate, selected)).toBe(false);
    expect(canPrefillInvestigationCandidate(result(), { ...candidate, documentId: 'doc-2' }, selected)).toBe(false);
    expect(canPrefillInvestigationCandidate(result(), { ...candidate, pageNumber: 0 }, selected)).toBe(false);
    expect(canPrefillInvestigationCandidate(result(), { ...candidate, value: 410000 }, selected)).toBe(false);
  });
});
