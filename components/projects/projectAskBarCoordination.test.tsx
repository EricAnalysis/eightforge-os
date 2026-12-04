import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ProjectAskBar,
  coordinationNoticeLabel,
  dispatchFor,
  improvementDraftKind,
  improvementOffer,
  type CoordinationDecision,
} from '@/components/projects/ProjectAskBar';
import { selectionEvidenceFromReportedState } from '@/lib/server/operatorResolutionSelector';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

const decision = (overrides: Partial<CoordinationDecision>): CoordinationDecision => ({
  situation: 'answerable', action: 'invoke', pathway: 'answer_from_evidence', capabilityId: 'operator_guidance',
  blockedReason: null, nextAction: 'Read the answer.', improvement: null, ...overrides,
});

describe('ProjectAskBar dispatch: every call goes to an existing entry point', () => {
  it('sends guidance to the Ask route in guidance mode', () => {
    expect(dispatchFor(decision({}), 'p1', "What's missing?", null, [])).toEqual({
      url: '/api/projects/p1/ask', body: { question: "What's missing?", mode: 'operator_guidance' }, kind: 'guidance',
    });
  });

  it('sends plain questions and contract ceilings to the Ask route without a mode', () => {
    for (const capabilityId of ['project_ask', 'contract_ceiling_answer']) {
      expect(dispatchFor(decision({ capabilityId }), 'p1', 'q', 'f1', [])).toEqual({ url: '/api/projects/p1/ask', body: { question: 'q' }, kind: 'ask' });
    }
  });

  it('sends general investigation to its own route only when the decision invokes it', () => {
    expect(dispatchFor(decision({ capabilityId: 'general_investigation' }), 'p1', 'q', null, [])?.url).toBe('/api/projects/p1/forgewing');
    expect(dispatchFor(decision({ capabilityId: 'general_investigation', action: 'blocked' }), 'p1', 'q', null, [])).toBeNull();
  });

  it('carries an explicit model through the selected capability without changing coordination', () => {
    expect(dispatchFor(decision({ capabilityId: 'project_ask' }), 'p1', 'q', null, [], 'claude-opus-5-5')?.body)
      .toEqual({ question: 'q', requestedModel: 'claude-opus-5-5' });
    expect(dispatchFor(decision({ capabilityId: 'general_investigation' }), 'p1', 'q', null, [], 'claude-sonnet-5-5')?.body)
      .toEqual({ question: 'q', history: [], requestedModel: 'claude-sonnet-5-5' });
  });

  it('calls nothing for blocked or clarify decisions, workflow guidance, improvement drafts or unknown capabilities', () => {
    expect(dispatchFor(decision({ action: 'blocked' }), 'p1', 'q', null, [])).toBeNull();
    expect(dispatchFor(decision({ action: 'clarify' }), 'p1', 'q', null, [])).toBeNull();
    for (const capabilityId of ['resolution_case_workflow', 'improvement_request', 'repository_plan_generation', 'nope', null]) {
      expect(dispatchFor(decision({ capabilityId }), 'p1', 'q', null, [])).toBeNull();
    }
  });
});

describe('ProjectAskBar improvement offer', () => {
  const improvement = (availability: 'available' | 'blocked', reason: string | null = null) =>
    ({ kind: 'suspected_system_defect' as const, availability, reason });

  it('offers a report beside an answer only when the decision carries one', () => {
    expect(improvementOffer(null)).toBeNull();
    expect(improvementOffer(decision({}))).toBeNull();
    expect(improvementOffer(decision({ improvement: improvement('available') }))).toBe('offer');
    expect(improvementOffer(decision({ improvement: improvement('blocked', 'missing_permission') }))).toBeNull();
    expect(improvementOffer(decision({ improvement: improvement('blocked', 'disabled') }))).toBeNull();
  });

  it('does not offer a second report when the report is already the pathway', () => {
    expect(improvementOffer(decision({ pathway: 'propose_improvement', capabilityId: 'improvement_request', improvement: improvement('available') }))).toBeNull();
  });

  it('maps the reading to the panel\'s provisional kinds', () => {
    expect(improvementDraftKind('suspected_system_defect')).toBe('defect');
    expect(improvementDraftKind('potential_capability_request')).toBe('feature');
  });

  it('labels situations worth showing and stays quiet for a plain answer', () => {
    expect(coordinationNoticeLabel(decision({}))).toBeNull();
    expect(coordinationNoticeLabel(decision({ situation: 'missing_permission' }))).toBe('Not available from this account');
    expect(coordinationNoticeLabel(decision({ situation: 'existing_workflow_limitation' }))).toBe('Not available in the current workflow');
    for (const situation of ['toString', '__proto__', 'constructor', 'answerable']) expect(coordinationNoticeLabel(decision({ situation }))).toBeNull();
  });
});

describe('ProjectAskBar wiring', () => {
  const bar = readFileSync(join(__dirname, 'ProjectAskBar.tsx'), 'utf8');
  const panel = readFileSync(join(__dirname, 'ImprovementRequestPanel.tsx'), 'utf8');

  it('selects Sonnet 5.5 in the local preview while hiding that selector in production', () => {
    const localHtml = renderToStaticMarkup(<ProjectAskBar projectId="p1" />);
    expect(localHtml).toContain('<option value="claude-sonnet-5-5" selected="">');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const productionHtml = renderToStaticMarkup(<ProjectAskBar projectId="p1" />);
      expect(productionHtml).not.toContain('forgewing-model');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('asks the coordination route before any other entry point', () => {
    const submit = bar.slice(bar.indexOf('async function submitAsk('));
    expect(submit.indexOf('/coordinate')).toBeGreaterThan(-1);
    expect(submit.indexOf('/coordinate')).toBeLessThan(submit.indexOf('dispatchFor('));
    expect(submit).not.toMatch(/fetch\(generalMode/);
  });

  it('only prefills the improvement form; review and confirmation stay with the operator', () => {
    const draftBlock = panel.slice(panel.indexOf('if (draft && draft.nonce !== appliedDraft)'), panel.indexOf('async function run('));
    expect(draftBlock).toContain('setStatement(');
    expect(draftBlock).toContain('setPreview(null)');
    expect(draftBlock).not.toMatch(/confirmNovel|reviewNovel|apiJson|setApproved|fetch\(/);
  });
});

describe('reported evidence state', () => {
  it('accepts only known states', () => {
    expect(selectionEvidenceFromReportedState('source_missing')).toEqual({ projectState: 'findings_open', primaryState: 'source_missing', nextSteps: [] });
    expect(selectionEvidenceFromReportedState('validation_not_run')).toEqual({ projectState: 'validation_not_run', primaryState: null, nextSteps: [] });
    for (const bad of ['grant_everything', '', null, 7, { state: 'source_missing' }]) expect(selectionEvidenceFromReportedState(bad)).toBeNull();
  });
});
