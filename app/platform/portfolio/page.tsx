'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PortfolioCommandCenter } from '@/components/PortfolioCommandCenter';
import { AskScopeEntry } from '@/components/platform/AskScopeEntry';
import { OperationalDiagnostics } from '@/components/platform/OperationalDiagnostics';
import { ForgeSurfaceState } from '@/components/forge/ForgeSurfaceState';
import { useCurrentOrg } from '@/lib/useCurrentOrg';
import { useOperationalModel } from '@/lib/useOperationalModel';
import type { PortfolioOverview } from '@/lib/server/portfolioCommandCenter';
import { usePlatformSessionToken } from '@/components/platform/PlatformSessionContext';

export default function PortfolioPage() {
  const { organization, loading: orgLoading } = useCurrentOrg();
  const sessionToken = usePlatformSessionToken();
  const {
    data: operationalModel,
    loading: operationalLoading,
    error: operationalError,
  } = useOperationalModel(!orgLoading && !!organization?.id);
  const [portfolioState, setPortfolio] = useState<{ organizationId: string; data: PortfolioOverview } | null>(null);
  const portfolio = portfolioState?.organizationId === organization?.id ? portfolioState?.data : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (orgLoading || !organization?.id || !sessionToken) return;

    let cancelled = false;

    const fetchPortfolio = async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(
          `/api/portfolio/overview?organizationId=${organization.id}`,
          { headers: { Authorization: `Bearer ${sessionToken}` } },
        );
        if (!response.ok) {
          if (!cancelled) {
            setError('Failed to load portfolio overview. If a project record is missing a code or snapshot, retry once backend reconciliation completes.');
          }
          return;
        }
        const data: PortfolioOverview = await response.json();
        if (!cancelled) setPortfolio({ organizationId: organization.id, data });
      } catch {
        if (!cancelled) setError('Failed to load portfolio data.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchPortfolio();
    return () => {
      cancelled = true;
    };
  }, [organization?.id, orgLoading, sessionToken]);

  if (orgLoading || loading) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
        <PortfolioPageHeader />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="ef-precision-card p-5">
              <div className="ef-skeleton h-3 w-28" />
              <div className="ef-skeleton mt-4 h-7 w-24" />
            </div>
          ))}
        </div>
        <div className="ef-precision-card h-80 p-5">
          <div className="ef-skeleton h-10 w-full" />
          <div className="ef-skeleton mt-4 h-16 w-full" />
          <div className="ef-skeleton mt-3 h-16 w-full" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
        <PortfolioPageHeader />
        <ForgeSurfaceState
          state="error"
          title="Portfolio Overview Unavailable"
          message={error}
          actionLabel="Retry"
          onAction={() => window.location.reload()}
        />
      </div>
    );
  }

  if (!portfolio || portfolio.totalProjects === 0) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
        <PortfolioPageHeader />
        <div className="ef-precision-card flex flex-col items-center justify-center px-6 py-16 text-center">
          <p className="ef-display text-[16px] font-semibold text-[var(--ef-text-primary)]">
            No projects in portfolio yet
          </p>
          <p className="mt-2 max-w-md text-[13px] text-[var(--ef-text-muted)]">
            Projects appear in the portfolio rollup once documents and validation snapshots have been generated.
          </p>
          <Link
            href="/platform/projects"
            className="ef-btn-primary mt-6 inline-flex items-center rounded-lg px-4 py-2 text-[12.5px]"
          >
            Open Projects Directory
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
      <PortfolioPageHeader projectCount={portfolio.totalProjects} />
      <PortfolioCommandCenter
        portfolio={portfolio}
        intelligenceSlot={(
          <AskScopeEntry
            scope="portfolio"
            scopeLabel="Portfolio"
            compact
            placeholder="Ask ForgeWing across projects, approvals, exposure, review work, and vendor risk…"
            chips={[
              'Which projects need review?',
              'Which projects are ready for approval?',
              'What is the total at risk amount?',
              'Show vendor risk',
              'Show blocked approvals',
              'What changed this week?',
            ]}
          />
        )}
      />
      <OperationalDiagnostics
        operationalModel={operationalModel}
        loading={operationalLoading}
        error={operationalError}
      />
    </div>
  );
}

function PortfolioPageHeader({ projectCount }: { projectCount?: number }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="text-[12px] font-semibold text-[var(--ef-purple-accent)]">
          Executive Experience · Portfolio Oversight
        </p>
        <h1 className="ef-display mt-1 text-[26px] font-bold tracking-tight text-[var(--ef-text-primary)]">
          Portfolio Risk &amp; Exposure
        </h1>
        <p className="mt-1 text-[13.5px] text-[var(--ef-text-secondary)]">
          Organization-level triage ranking projects by financial exposure, approval posture, and vendor risk.
        </p>
      </div>
      {projectCount !== undefined ? (
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-3.5 py-1.5 shadow-[var(--ef-rim-light)]">
          <span className="h-2 w-2 rounded-full bg-[var(--ef-purple-primary)]" />
          <span className="ef-tabular text-[12px] font-semibold text-[var(--ef-text-primary)]">
            {projectCount} {projectCount === 1 ? 'Project' : 'Projects'}
          </span>
        </div>
      ) : null}
    </div>
  );
}
