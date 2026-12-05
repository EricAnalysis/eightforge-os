'use client';

import Link from 'next/link';
import { use, useMemo } from 'react';
import { ArrowLeft } from 'lucide-react';
import { ProjectOverview } from '@/components/projects/ProjectOverview';
import { ValidatorTab } from '@/components/projects/ValidatorTab';
import { ForgeSurfaceState } from '@/components/forge/ForgeSurfaceState';
import { buildProjectOverviewModel } from '@/lib/projectOverview';
import { useGovernedProjectAuthority } from '@/lib/useGovernedProjectAuthority';
import { useProjectWorkspaceData } from '@/lib/useProjectWorkspaceData';

export default function ProjectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const data = useProjectWorkspaceData(id);
  // V1 acceptance: the overview model's stored contract values need the
  // explicit serving mode (null = the server's legacy answer) and, under
  // guarded serving, the current generations.
  const authorityRevision = JSON.stringify([
    data.documents.map((document) => [
      document.id,
      document.authority_revision,
      document.processed_at,
      document.authority_status,
      document.precedence_rank,
      document.operator_override_precedence,
    ]),
    data.documentRelationships,
  ]);
  const governedAuthority = useGovernedProjectAuthority(id, authorityRevision);

  const model = useMemo(() => {
    if (!data.project) return null;
    return buildProjectOverviewModel({
      project: data.project,
      documents: data.documents,
      documentReviews: data.documentReviews,
      decisions: data.decisions,
      tasks: data.tasks,
      activityEvents: data.activityEvents,
      members: data.members,
      validationFindings: data.validationFindings,
      documentRelationships: data.documentRelationships,
      serving: { servingMode: governedAuthority === null ? 'legacy' : 'guarded', governedAuthority },
    });
  }, [
    governedAuthority,
    data.documentRelationships,
    data.activityEvents,
    data.decisions,
    data.documentReviews,
    data.documents,
    data.members,
    data.project,
    data.tasks,
    data.validationFindings,
  ]);

  if (data.loading || data.orgLoading) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6 lg:px-8">
        <Link
          href="/platform/projects"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to projects
        </Link>
        <div className="ef-precision-card p-6">
          <div className="ef-skeleton h-4 w-36" />
          <div className="ef-skeleton mt-3 h-8 w-80 max-w-full" />
          <div className="ef-skeleton mt-3 h-4 w-2/3" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="ef-precision-card p-4">
              <div className="ef-skeleton h-3 w-28" />
              <div className="ef-skeleton mt-4 h-7 w-24" />
              <div className="ef-skeleton mt-3 h-3 w-36" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (data.pageError) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
        <Link
          href="/platform/projects"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to projects
        </Link>
        <ForgeSurfaceState
          state="error"
          title="Unable to Load Project Workspace"
          message={data.pageError}
          actionLabel="Retry"
          onAction={() => void data.refetch()}
        />
      </div>
    );
  }

  if (data.notFound || !model) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
        <Link
          href="/platform/projects"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to projects
        </Link>
        <ForgeSurfaceState
          state="empty"
          title="Project Not Found"
          message="This project was not found or you no longer have organization access to it."
        />
      </div>
    );
  }

  return (
    <ProjectOverview
      model={model}
      documents={data.documents}
      documentRelationships={data.documentRelationships}
      transactionDatasets={data.transactionDatasets}
      transactionSummary={data.transactionSummary}
      validationFindings={data.validationFindings}
      validationEvidence={data.validationEvidence}
      executionItems={data.executionItems}
      decisions={data.decisions}
      tasks={data.tasks}
      members={data.members}
      activityEvents={data.activityEvents}
      loadIssue={data.loadIssue}
      onProjectRefresh={data.refetch}
      governedAuthority={governedAuthority}
      validatorTab={(issueObjects) => (
        <ValidatorTab
          projectId={id}
          documents={data.documents}
          documentRelationships={data.documentRelationships}
          governedAuthority={governedAuthority}
          transactionDatasets={data.transactionDatasets}
          transactionSummary={data.transactionSummary}
          validationEvidence={data.validationEvidence}
          issueObjects={issueObjects}
          findingsEmptyState={model.decision_empty_state}
          onProjectRefresh={data.refetch}
        />
      )}
    />
  );
}
