import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { IssueObject } from '@/lib/issueObjects';
import { ValidatorDecisionExecutionPanel } from './ValidatorDecisionExecutionPanel';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock('@/lib/supabaseClient', () => ({ supabase: { auth: { getSession: vi.fn() } } }));

function issueFor(ruleId: string, executionStatus: 'open' | 'resolved' = 'open'): IssueObject {
  return {
    issueId: `issue-${ruleId}`,
    projectId: 'project-1',
    finding: {
      id: `finding-${ruleId}`,
      project_id: 'project-1',
      rule_id: ruleId,
      subject_id: 'fact:invoice-doc-1:line:6',
    },
    executionItemId: 'execution-1',
    executionItem: { status: executionStatus, outcome: null, override_reason: null },
  } as unknown as IssueObject;
}

function renderPanel(issue: IssueObject): string {
  return renderToStaticMarkup(<ValidatorDecisionExecutionPanel issue={issue} onActionComplete={() => {}} />);
}

// Marker rendered only by ManualRateLinkResolutionPanel.
const RATE_LINK_PANEL_MARKER = 'Source invoice rate code';

describe('ValidatorDecisionExecutionPanel primary workflow', () => {
  it('keeps Confirm / Correct / Override primary for CROSS_DOCUMENT_CONTRACT_RATE_EXISTS, rate link secondary', () => {
    const html = renderPanel(issueFor('CROSS_DOCUMENT_CONTRACT_RATE_EXISTS'));
    for (const label of ['Confirm', 'Correct', 'Override']) expect(html).toContain(`>${label}</button>`);
    expect(html).toContain('data-testid="secondary-rate-link"');
    expect(html).toContain('Link Rate Manually');
    expect(html).toContain('They do not change a source fact or governing authority.');
    // Collapsed until the operator asks for it; never replaces the decision panel.
    expect(html).not.toContain(RATE_LINK_PANEL_MARKER);
    expect(html.indexOf('>Override</button>')).toBeLessThan(html.indexOf('Link Rate Manually'));
  });

  it('leads with the rate-link panel for FINANCIAL_RATE_CODE_MISSING', () => {
    const html = renderPanel(issueFor('FINANCIAL_RATE_CODE_MISSING'));
    expect(html).toContain(RATE_LINK_PANEL_MARKER);
    expect(html).not.toContain('>Confirm</button>');
    expect(html).not.toContain('data-testid="secondary-rate-link"');
  });

  it('offers no rate link for rules a manual link cannot close, or once the item is resolved', () => {
    const other = renderPanel(issueFor('FINANCIAL_NTE_EXCEEDED'));
    expect(other).toContain('>Confirm</button>');
    expect(other).not.toContain('data-testid="secondary-rate-link"');

    const resolved = renderPanel(issueFor('CROSS_DOCUMENT_CONTRACT_RATE_EXISTS', 'resolved'));
    expect(resolved).toContain('Resolved');
    expect(resolved).not.toContain('data-testid="secondary-rate-link"');
  });

  it('embeds authorized decision review controls when a decision is linked without an execution item', () => {
    const decisionBacked = {
      issueId: 'issue-decision-only',
      projectId: 'project-1',
      findingId: 'finding-decision-only',
      decisionId: 'decision-1',
      decision: { id: 'decision-1', status: 'open' },
      executionItemId: null,
      executionItem: null,
      evidenceTargets: [],
      finding: {
        id: 'finding-decision-only',
        project_id: 'project-1',
        rule_id: 'FINANCIAL_NTE_EXCEEDED',
        subject_id: 'project:project-1',
        severity: 'critical',
        status: 'open',
      },
    } as unknown as IssueObject;

    const html = renderPanel(decisionBacked);
    expect(html).toContain('data-testid="validator-decision-controls"');
    expect(html).toContain('Hold / In Review');
    expect(html).toContain('Escalate');
    expect(html).toContain('Confirm Valid');
    expect(html).not.toContain('No execution item exists yet for this finding.');
  });

  it('holds approval-impacting execution for diagnostic findings from failed attempts and offers recovery actions', () => {
    const diagnosticIssue = {
      issueId: 'issue-diagnostic',
      projectId: 'project-1',
      findingId: 'finding-diagnostic',
      decisionId: null,
      decision: null,
      executionItemId: null,
      executionItem: null,
      evidenceTargets: [],
      finding: {
        id: 'finding-diagnostic',
        project_id: 'project-1',
        rule_id: 'SOURCES_NO_CONTRACT',
        subject_id: 'project:project-1',
        severity: 'critical',
        status: 'open',
      },
    } as unknown as IssueObject;

    const html = renderToStaticMarkup(
      <ValidatorDecisionExecutionPanel
        issue={diagnosticIssue}
        isDiagnosticFromAttempt
        onOpenUpload={() => {}}
        onActionComplete={() => {}}
      />,
    );
    expect(html).toContain('data-testid="validator-diagnostic-recovery"');
    expect(html).toContain('Upload Missing Source Document');
    expect(html).not.toContain('>Confirm</button>');
    expect(html).not.toContain('>Override</button>');
  });

  it('provides source upload and recovery actions for missing-source findings without execution items', () => {
    const missingSourceIssue = {
      issueId: 'issue-missing-source',
      projectId: 'project-1',
      findingId: 'finding-missing-source',
      decisionId: null,
      decision: null,
      executionItemId: null,
      executionItem: null,
      evidenceTargets: [],
      finding: {
        id: 'finding-missing-source',
        project_id: 'project-1',
        rule_id: 'SOURCES_NO_CONTRACT',
        subject_id: 'project:project-1',
        severity: 'critical',
        status: 'open',
      },
    } as unknown as IssueObject;

    const html = renderToStaticMarkup(
      <ValidatorDecisionExecutionPanel
        issue={missingSourceIssue}
        onOpenUpload={() => {}}
        onActionComplete={() => {}}
      />,
    );
    expect(html).toContain('data-testid="validator-no-execution-recovery"');
    expect(html).toContain('Upload Missing Document');
    expect(html).toContain('Open Linked Project Documents');
  });
});
