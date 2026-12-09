'use client';

import React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type {
  PortfolioOverview,
  PortfolioMetrics,
  VendorRiskItem,
  IssueTypeCount,
} from '@/lib/server/portfolioCommandCenter';

interface PortfolioCommandCenterProps {
  portfolio: PortfolioOverview;
  intelligenceSlot?: React.ReactNode;
}

function projectHasEvaluatedSnapshot(project: PortfolioMetrics): boolean {
  return project.hasApprovalSnapshot === true;
}

/**
 * PortfolioCommandCenter
 * Executive-density workspace portfolio triage surface.
 * Preserves authoritative server metrics from /api/portfolio/overview.
 */
export function PortfolioCommandCenter({
  portfolio,
  intelligenceSlot,
}: PortfolioCommandCenterProps) {
  return (
    <div className="space-y-5">
      <PortfolioStatusStrip portfolio={portfolio} />

      {intelligenceSlot ? <div>{intelligenceSlot}</div> : null}

      <Tabs defaultValue="projects" className="w-full">
        <TabsList className="grid w-full max-w-lg grid-cols-3">
          <TabsTrigger value="projects">
            Projects ({portfolio.topRiskProjects.length})
          </TabsTrigger>
          <TabsTrigger value="vendors">
            Vendor Risk ({portfolio.vendorRiskSummary.length})
          </TabsTrigger>
          <TabsTrigger value="issues">Issue Mix</TabsTrigger>
        </TabsList>

        <TabsContent value="projects" className="mt-5 space-y-3">
          <ProjectStack projects={portfolio.topRiskProjects} />
        </TabsContent>

        <TabsContent value="vendors" className="mt-5 space-y-4">
          <VendorRiskTable vendors={portfolio.vendorRiskSummary} quantified={(portfolio.snapshotCoverage?.financial ?? 0) > 0} />
        </TabsContent>

        <TabsContent value="issues" className="mt-5 space-y-4">
          <IssueTypeRanking issues={portfolio.issueTypeRanking} />
        </TabsContent>
      </Tabs>

      <RecentActivityStrip activities={portfolio.recentActivity} />
    </div>
  );
}

function PortfolioStatusStrip({ portfolio }: { portfolio: PortfolioOverview }) {
  const missingSnapshots = portfolio.projectsByStatus.not_evaluated ?? portfolio.totalProjects;
  const anyEvaluatedSnapshot = portfolio.totalProjects > missingSnapshots;
  const quantified = (portfolio.snapshotCoverage?.financial ?? 0) > 0;

  return (
    <div className="grid grid-cols-1 divide-y divide-[var(--ef-border-subtle-a80)] overflow-hidden rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-4">
      <MetricCard
        label="Requires Verification"
        value={quantified ? formatCurrency(portfolio.totalRequiresVerification) : 'Not quantified'}
        subtext={quantified ? 'From quantified approval snapshots' : 'Published snapshots do not quantify exposure'}
        icon={<AlertCircle className="h-4 w-4 text-[var(--ef-critical)]" />}
        status={anyEvaluatedSnapshot && portfolio.totalRequiresVerification > 0 ? 'critical' : 'muted'}
      />
      <MetricCard
        label="At-Risk Exposure"
        value={quantified ? formatCurrency(portfolio.totalAtRisk) : 'Not quantified'}
        subtext={quantified ? 'From quantified approval snapshots' : 'Published snapshots do not quantify exposure'}
        icon={<AlertTriangle className="h-4 w-4 text-[var(--ef-warning)]" />}
        status={anyEvaluatedSnapshot && portfolio.totalAtRisk > 0 ? 'warning' : 'muted'}
      />
      <MetricCard
        label="Snapshot Review Queue"
        value={portfolio.projectsByStatus.requires_review.toString()}
        subtext="Projects flagged in approval snapshots"
        icon={<Clock className="h-4 w-4 text-[var(--ef-purple-primary)]" />}
        status="info"
      />
      <MetricCard
        label={anyEvaluatedSnapshot ? 'Approved Snapshots' : 'Approval Snapshots'}
        value={anyEvaluatedSnapshot ? portfolio.projectsByStatus.healthy.toString() : '0 evaluated'}
        subtext={
          anyEvaluatedSnapshot
            ? `Latest stored status; ${missingSnapshots} not evaluated`
            : `${missingSnapshots} project${missingSnapshots === 1 ? '' : 's'} without an approval snapshot`
        }
        icon={
          anyEvaluatedSnapshot ? (
            <CheckCircle2 className="h-4 w-4 text-[var(--ef-success)]" />
          ) : (
            <Clock className="h-4 w-4 text-[var(--ef-text-muted)]" />
          )
        }
        status={anyEvaluatedSnapshot ? 'success' : 'muted'}
      />
    </div>
  );
}

function MetricCard({
  label,
  value,
  subtext,
  icon,
  status,
}: {
  label: string;
  value: string;
  subtext?: string;
  icon: React.ReactNode;
  status: 'critical' | 'warning' | 'info' | 'success' | 'muted';
}) {
  const toneBorder = {
    critical: 'border-[var(--ef-critical-a30)]',
    warning: 'border-[var(--ef-warning-a30)]',
    info: 'border-[var(--ef-purple-border)]',
    success: 'border-[var(--ef-success-a30)]',
    muted: 'border-[var(--ef-border-subtle-a80)]',
  };

  const valueTone = {
    critical: 'text-[var(--ef-critical)]',
    warning: 'text-[var(--ef-warning)]',
    info: 'text-[var(--ef-purple-accent)]',
    success: 'text-[var(--ef-success)]',
    muted: 'text-[var(--ef-text-secondary)]',
  };

  return (
    <div className="px-5 py-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] font-medium text-[var(--ef-text-muted)]">
          {label}
        </p>
        {icon}
      </div>
      <p className={`ef-display ef-tabular mt-2 text-[22px] font-semibold tracking-tight ${valueTone[status]}`}>
        {value}
      </p>
      {subtext ? (
        <p className="mt-1 text-[11.5px] leading-snug text-[var(--ef-text-muted)]">
          {subtext}
        </p>
      ) : null}
    </div>
  );
}

function ProjectStack({ projects }: { projects: PortfolioMetrics[] }) {
  if (projects.length === 0) {
    return (
      <Card className="p-10 text-center">
        <p className="text-[13.5px] text-[var(--ef-text-muted)]">
          No projects with risk scoring yet.
        </p>
      </Card>
    );
  }

  return (
    <div className="space-y-2.5">
      {projects.map((project) => (
        <ProjectCard key={project.projectId} project={project} />
      ))}
    </div>
  );
}

function ProjectCard({ project }: { project: PortfolioMetrics }) {
  const evaluated = projectHasEvaluatedSnapshot(project);
  const statusBorder = {
    not_evaluated: 'border-l-[var(--ef-border-strong)]',
    healthy: evaluated ? 'border-l-[var(--ef-success)]' : 'border-l-[var(--ef-border-strong)]',
    at_risk: 'border-l-[var(--ef-warning)]',
    blocked: 'border-l-[var(--ef-critical)]',
    requires_review: 'border-l-[var(--ef-purple-primary)]',
  };

  const snapshotVariant = {
    blocked: 'destructive',
    requires_review: 'secondary',
    at_risk: 'secondary',
    healthy: 'success',
    not_evaluated: 'outline',
  } as const;
  const snapshotLabel = {
    blocked: 'Snapshot blocked',
    requires_review: 'Snapshot needs review',
    at_risk: 'Snapshot has exposure',
    healthy: 'Snapshot clear',
    not_evaluated: 'Not evaluated',
  };

  return (
    <Link
      href={`/platform/projects/${project.projectId}`}
      className={`ef-precision-card group block border-l-[3.5px] p-4 transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-elevated)] ${statusBorder[project.status]}`}
    >
      <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-12">
        <div className="lg:col-span-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[14px] font-semibold text-[var(--ef-text-primary)] group-hover:text-[var(--ef-purple-accent)]">
              {project.projectName}
            </h3>
            {project.projectCode ? (
              <span className="ef-tabular rounded border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-1.5 py-0.5 text-[11px] text-[var(--ef-text-muted)]">
                {project.projectCode}
              </span>
            ) : null}
          </div>
          {project.blockedInvoices > 0 ? (
            <p className="mt-1 inline-flex items-center gap-1 text-[12px] text-[var(--ef-critical)]">
              <AlertCircle className="h-3.5 w-3.5" />
              {project.blockedInvoices} blocked invoice
              {project.blockedInvoices !== 1 ? 's' : ''}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3 lg:col-span-4">
          <div className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-3 py-1.5 text-center">
            <div className="ef-tabular text-[17px] font-bold text-[var(--ef-text-primary)]">
              {evaluated && project.hasFinancialSnapshot ? project.riskScore : '—'}
            </div>
            <div className="text-[10.5px] text-[var(--ef-text-muted)]">
              {evaluated && project.hasFinancialSnapshot ? 'Risk Score' : 'Snapshot'}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {project.requiresVerificationAmount > 0 ? (
              <Badge variant="destructive">
                Verify: {formatCurrency(project.requiresVerificationAmount)}
              </Badge>
            ) : null}
            {project.atRiskAmount > 0 ? (
              <Badge variant="secondary">
                At Risk: {formatCurrency(project.atRiskAmount)}
              </Badge>
            ) : null}
            {!evaluated ? (
              <span className="text-[12px] text-[var(--ef-text-muted)]">
                No approval snapshot yet
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 lg:col-span-4 lg:justify-end">
          <div className="text-[12px] lg:text-right">
            {project.issuesCount > 0 ? (
              <div className="font-semibold text-[var(--ef-critical)]">
                {project.issuesCount} issue{project.issuesCount !== 1 ? 's' : ''}
              </div>
            ) : null}
            {project.overdueActionsCount > 0 ? (
              <div className="text-[var(--ef-warning)]">
                {project.overdueActionsCount} overdue
              </div>
            ) : null}
            {project.issuesCount === 0 && project.overdueActionsCount === 0 ? (
              evaluated ? (
                <div className={project.status === 'healthy' ? 'font-medium text-[var(--ef-success)]' : 'font-medium text-[var(--ef-warning)]'}>{snapshotLabel[project.status]}</div>
              ) : (
                <div className="font-medium text-[var(--ef-text-muted)]">Not evaluated</div>
              )
            ) : null}
            <div className="ef-tabular mt-0.5 text-[11.5px] text-[var(--ef-text-muted)]">
              {new Date(project.lastActivityAt).toLocaleDateString()}
            </div>
          </div>

          <Badge variant={evaluated ? snapshotVariant[project.status] : 'outline'}>
            {evaluated ? project.status.replace(/_/g, ' ').toUpperCase() : 'NO SNAPSHOT'}
          </Badge>
          <ArrowRight className="h-4 w-4 shrink-0 text-[var(--ef-text-muted)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ef-purple-accent)]" />
        </div>
      </div>
    </Link>
  );
}

function VendorRiskTable({ vendors, quantified }: { vendors: VendorRiskItem[]; quantified: boolean }) {
  if (vendors.length === 0) {
    return (
      <Card className="p-10 text-center">
        <p className="text-[13.5px] text-[var(--ef-text-muted)]">
          No vendor risk data available yet.
        </p>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] text-[12px] font-semibold text-[var(--ef-text-muted)]">
            <tr>
              <th className="px-4 py-3 text-left">Vendor</th>
              <th className="px-4 py-3 text-right">Requires Verification</th>
              <th className="px-4 py-3 text-right">Blocked Invoices</th>
              <th className="px-4 py-3 text-right">Projects</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--ef-border-subtle-a60)]">
            {vendors.map((vendor) => (
              <tr key={vendor.vendor} className="transition hover:bg-[var(--ef-surface-hover)]">
                <td className="px-4 py-3.5 font-semibold text-[var(--ef-text-primary)]">
                  {vendor.vendor}
                </td>
                <td className="ef-tabular px-4 py-3.5 text-right font-semibold text-[var(--ef-critical)]">
                  {quantified ? formatCurrency(vendor.requiresVerificationAmount) : 'Not quantified'}
                </td>
                <td className="px-4 py-3.5 text-right">
                  <Badge variant={vendor.blockedInvoices > 0 ? 'destructive' : 'outline'}>
                    {vendor.blockedInvoices}
                  </Badge>
                </td>
                <td className="ef-tabular px-4 py-3.5 text-right text-[var(--ef-text-secondary)]">
                  {vendor.projectCount}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function IssueTypeRanking({ issues }: { issues: IssueTypeCount[] }) {
  const issueLabels = {
    rate_mismatch: 'Rate Mismatch',
    missing_support: 'Missing Support',
    quantity_mismatch: 'Quantity Mismatch',
  };

  const issueColors = {
    rate_mismatch: 'bg-[var(--ef-critical)]',
    missing_support: 'bg-[var(--ef-warning)]',
    quantity_mismatch: 'bg-[var(--ef-purple-primary)]',
  };

  const totalIssues = issues.reduce((sum, i) => sum + i.count, 0);

  if (totalIssues === 0) {
    return (
      <Card className="p-10 text-center">
        <p className="text-[13.5px] text-[var(--ef-text-muted)]">
          No open issue categories reported across the portfolio.
        </p>
      </Card>
    );
  }

  return (
    <Card className="space-y-4 p-5">
      {issues.map((issue) => (
        <div key={issue.type}>
          <div className="mb-1.5 flex items-center justify-between text-[13px]">
            <span className="font-medium text-[var(--ef-text-primary)]">
              {issueLabels[issue.type]}
            </span>
            <span className="ef-tabular font-semibold text-[var(--ef-text-secondary)]">
              {issue.count} ({issue.percentage.toFixed(1)}%)
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--ef-surface-elevated)]">
            <div
              className={`h-full rounded-full ${issueColors[issue.type]}`}
              style={{ width: `${issue.percentage}%` }}
            />
          </div>
        </div>
      ))}
    </Card>
  );
}

function RecentActivityStrip({
  activities,
}: {
  activities: Array<{
    timestamp: string;
    projectId: string;
    projectName: string;
    event: string;
  }>;
}) {
  if (activities.length === 0) return null;

  return (
    <Card className="p-5">
      <h3 className="ef-display mb-3.5 text-[14.5px] font-semibold text-[var(--ef-text-primary)]">
        Recent Portfolio Activity
      </h3>
      <div className="space-y-3">
        {activities.slice(0, 6).map((activity, i) => (
          <div
            key={i}
            className="flex items-start gap-3 border-b border-[var(--ef-border-subtle-a50)] pb-3 last:border-b-0 last:pb-0"
          >
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ef-text-muted)]" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] text-[var(--ef-text-primary)]">
                {activity.event}
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--ef-text-muted)]">
                <Link
                  href={`/platform/projects/${activity.projectId}`}
                  className="font-medium text-[var(--ef-purple-accent)] hover:underline"
                >
                  {activity.projectName}
                </Link>{' '}
                · {new Date(activity.timestamp).toLocaleString()}
              </p>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function formatCurrency(amount: number): string {
  if (amount >= 1_000_000) {
    return `$${(amount / 1_000_000).toFixed(1)}M`;
  }
  if (amount >= 1_000) {
    return `$${(amount / 1_000).toFixed(1)}K`;
  }
  return `$${amount.toFixed(0)}`;
}
