import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PortfolioCommandCenter } from '@/components/PortfolioCommandCenter';
import type { PortfolioOverview } from '@/lib/server/portfolioCommandCenter';

function fixture(status: 'blocked' | 'healthy', financial: boolean): PortfolioOverview {
  return {
    totalProjects: 1, totalRequiresVerification: 0, totalAtRisk: 0, totalBlocked: 0,
    snapshotCoverage: { published: 1, financial: financial ? 1 : 0 },
    projectsByStatus: { healthy: status === 'healthy' ? 1 : 0, blocked: status === 'blocked' ? 1 : 0, at_risk: 0, requires_review: 0, not_evaluated: 0 },
    topRiskProjects: [{
      projectId: 'p1', projectName: 'Snapshot project', projectCode: 'P1', status,
      hasApprovalSnapshot: true, hasFinancialSnapshot: financial,
      requiresVerificationAmount: 0, atRiskAmount: 0, blockedAmount: 0,
      blockedInvoices: 0, totalInvoices: 0, issuesCount: 0, rateMismatchCount: 0,
      missingSupportCount: 0, quantityMismatchCount: 0, overdueActionsCount: 0,
      riskScore: 0, priority: 'low', lastActivityAt: '2026-12-09T12:00:00Z',
    }],
    vendorRiskSummary: [], issueTypeRanking: [], recentActivity: [],
  };
}

describe('Portfolio stored-snapshot presentation', () => {
  it('does not call an unquantified blocked snapshot healthy, clear, or low-risk', () => {
    const html = renderToStaticMarkup(createElement(PortfolioCommandCenter, { portfolio: fixture('blocked', false) }));
    expect(html).toContain('Not quantified');
    expect(html).toContain('Snapshot blocked');
    expect(html).not.toContain('Snapshot clear');
    expect(html).not.toContain('Validated / Healthy');
    expect(html).not.toContain('>LOW<');
  });

  it('recognizes a real approved zero-value snapshot rather than inferring absence from zero amounts', () => {
    const html = renderToStaticMarkup(createElement(PortfolioCommandCenter, { portfolio: fixture('healthy', true) }));
    expect(html).toContain('Approved Snapshots');
    expect(html).toContain('Snapshot clear');
    expect(html).not.toContain('Not quantified');
    expect(html).not.toContain('No approval snapshot yet');
  });
});
