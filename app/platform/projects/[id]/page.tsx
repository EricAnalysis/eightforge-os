'use client';

import Link from 'next/link';
import { use, useMemo } from 'react';
import { ProjectOverview } from '@/components/projects/ProjectOverview';
import { ValidatorTab } from '@/components/projects/ValidatorTab';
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
    data.documents.map((document) => [document.id, document.authority_revision, document.processed_at,
      document.authority_status, document.precedence_rank, document.operator_override_precedence]),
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
      <div className="space-y-3 px-8 py-10">
        <Link href="/platform/projects" className="text-[11px] text-[var(--ef-purple-primary)] hover:underline">
          Back to projects
        </Link>
        <p className="text-[11px] text-[var(--ef-text-muted)]">Loading project overview...</p>
      </div>
    );
  }

  if (data.pageError) {
    return (
      <div className="space-y-3 px-8 py-10">
        <Link href="/platform/projects" className="text-[11px] text-[var(--ef-purple-primary)] hover:underline">
          Back to projects
        </Link>
        <div className="rounded-sm border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-a10)] px-4 py-3 text-[11px] text-[var(--ef-critical)]">
          {data.pageError}
        </div>
      </div>
    );
  }

  if (data.notFound || !model) {
    return (
      <div className="space-y-3 px-8 py-10">
        <Link href="/platform/projects" className="text-[11px] text-[var(--ef-purple-primary)] hover:underline">
          Back to projects
        </Link>
        <div className="rounded-sm border border-[var(--ef-border-subtle-a70)] bg-[var(--ef-background-secondary)] px-4 py-4 text-[11px] text-[var(--ef-text-muted)]">
          Project not found, or you no longer have access to it.
        </div>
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
