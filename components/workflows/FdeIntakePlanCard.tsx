import type { FdeIntakePlan } from '@/lib/projectIntelligence/fdeIntakePlan';

const humanize = (value: string) => value.replaceAll('_', ' ');

const LADDER_RUNGS = [
  { id: 'core_platform', step: '01', label: 'Core' },
  { id: 'configuration', step: '02', label: 'Config' },
  { id: 'mapping', step: '03', label: 'Mapping' },
  { id: 'rule', step: '04', label: 'Rule' },
  { id: 'code', step: '05', label: 'Code' },
] as const;

/** Read-only proposal. The assessment review on this page does not approve this plan. */
export function FdeIntakePlanCard({ plan, reviewStatus }: { plan: FdeIntakePlan; reviewStatus?: string }) {
  const open = plan.informationNeeds.filter((need) => need.state !== 'confirmed');
  const fileNameById = new Map(plan.pinnedInputs.suppliedFiles.map((file) => [file.attachmentId, file.filename]));
  const sourceLabel = (id: string) => fileNameById.has(id) ? `${fileNameById.get(id)} (${id})` : id;
  const normalizedRung = (plan.deploymentApproach.rung ?? '').toLowerCase();

  return (
    <section className="ef-fw-surface space-y-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ef-border-subtle-a80)] pb-3.5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex rounded-full border border-dashed border-[var(--ef-fw-border)] bg-[var(--ef-purple-primary-a12)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ef-purple-accent)]">
              ForgeWing FDE · Read-Only Proposal
            </span>
            <span className="ef-tabular text-[11.5px] text-[var(--ef-text-muted)]">
              Assessment v{plan.pinnedInputs.assessmentVersion}
            </span>
          </div>
          <h2 className="ef-display mt-2 text-[16px] font-bold text-[var(--ef-text-primary)]">
            FDE intake plan
          </h2>
          <p className="mt-1 text-[12.5px] text-[var(--ef-text-secondary)]">
            Read-only proposal from assessment version {plan.pinnedInputs.assessmentVersion}.{' '}
            {reviewStatus ? `FDE plan status: ${humanize(reviewStatus)}.` : 'Plan review is pending;'}{' '}
            The assessment review does not approve a deployment recommendation.
          </p>
        </div>
      </div>

      {/* 5-Rung Visual Adaptation Ladder */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {LADDER_RUNGS.map((rung) => {
          const matched =
            normalizedRung.includes(rung.label.toLowerCase()) ||
            normalizedRung === rung.id;
          return (
            <div
              key={rung.id}
              className={`rounded-xl border px-3 py-2.5 transition ${
                matched
                  ? 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a14)] shadow-[var(--ef-rim-light)]'
                  : 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)]'
              }`}
            >
              <p className={`ef-tabular text-[10.5px] font-semibold ${matched ? 'text-[var(--ef-purple-accent)]' : 'text-[var(--ef-text-muted)]'}`}>
                {rung.step}{matched ? ' · Proposed' : ''}
              </p>
              <p className="mt-0.5 text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
                {rung.label}
              </p>
            </div>
          );
        })}
      </div>

      <div className="grid gap-3 text-xs text-[var(--ef-text-secondary)] md:grid-cols-2">
        <div>
          <h3 className="font-semibold text-[var(--ef-text-primary)]">Workflow understanding</h3>
          <p className="mt-1">Existing process: {plan.workflowUnderstanding.existingProcess ?? 'Not established'}</p>
          <p>Required inputs: {plan.workflowUnderstanding.requiredInputs.join(', ') || 'Not established'}</p>
          <p>Expected outputs: {plan.workflowUnderstanding.expectedOutputs.join(', ') || 'Not established'}</p>
        </div>
        <div>
          <h3 className="font-semibold text-[var(--ef-text-primary)]">Rules and human decisions</h3>
          <p className="mt-1">Proposed rules: {plan.workflowUnderstanding.proposedBusinessRules.join('; ') || 'None established'}</p>
          <p>Human decisions: {plan.workflowUnderstanding.humanDecisions.join('; ') || 'None described'}</p>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <div>
          <h3 className="text-[11px] uppercase tracking-wide text-[var(--ef-text-faint)]">Customer need</h3>
          <p className="mt-1 whitespace-pre-wrap text-xs text-[var(--ef-text-secondary)]">{plan.workflowUnderstanding.objective ?? 'Objective not supplied'}</p>
          {plan.workflowUnderstanding.expectedOutcome && <p className="mt-1 text-xs text-[var(--ef-text-muted)]">Outcome: {plan.workflowUnderstanding.expectedOutcome}</p>}
        </div>
        <div>
          <h3 className="text-[11px] uppercase tracking-wide text-[var(--ef-text-faint)]">Deployment approach</h3>
          <p className="mt-1 text-xs text-[var(--ef-text-primary)]">{plan.deploymentApproach.rung ? humanize(plan.deploymentApproach.rung) : 'Undetermined'}</p>
          <p className="mt-1 text-xs text-[var(--ef-text-muted)]">{plan.deploymentApproach.rationale}</p>
        </div>
        <div>
          <h3 className="text-[11px] uppercase tracking-wide text-[var(--ef-text-faint)]">Human review</h3>
          <p className="mt-1 text-xs text-[var(--ef-text-primary)]">{reviewStatus ? `FDE plan: ${humanize(reviewStatus)}` : 'Pending FDE plan review'}</p>
          <p className="mt-1 text-xs text-[var(--ef-text-muted)]">{plan.humanReview.requiredDecision}</p>
        </div>
      </div>

      <div>
        <h3 className="text-xs font-semibold text-[var(--ef-text-primary)]">Information to resolve ({open.length})</h3>
        {open.length ? (
          <ul className="mt-1 space-y-1 text-xs text-[var(--ef-text-secondary)]">
            {open.map((need, index) => (
              <li key={`${need.stepId ?? 'workflow'}:${need.description}:${index}`}>
                <span className="font-medium">{humanize(need.state)}</span>: {need.description}
                {need.stepId && <span className="text-[var(--ef-text-muted)]"> · Step {need.stepId}</span>}
                {need.sourceIds.length > 0 && <span className="text-[var(--ef-text-muted)]"> · Source {need.sourceIds.map(sourceLabel).join(', ')}</span>}
              </li>
            ))}
          </ul>
        ) : <p className="mt-1 text-xs text-[var(--ef-text-muted)]">{plan.readiness.blockers.length > 0 ? plan.readiness.blockers.join('; ') : 'No information gaps identified in the stored sources. A reviewer must still confirm the plan.'}</p>}
      </div>

      <div>
        <h3 className="text-xs font-semibold text-[var(--ef-text-primary)]">Capability matches and engineering work</h3>
        <ul className="mt-1 space-y-2 text-xs text-[var(--ef-text-secondary)]">
          {plan.capabilityMatches.map((match) => {
            const approach = plan.deploymentApproach.steps.find((step) => step.stepId === match.stepId);
            return (
              <li key={match.stepId} className="rounded border border-[var(--ef-border-subtle)] p-2">
                <p className="font-medium text-[var(--ef-text-primary)]">{match.requirement || 'Requirement not described'} <span className="font-normal text-[var(--ef-text-muted)]">· Step {match.stepId}</span></p>
                <p className="mt-1">{match.capabilityId ? `Catalogue candidate: ${humanize(match.capabilityId)} (${humanize(match.status ?? 'unknown')})` : 'No established catalogue match'}</p>
                <p>Approach: {approach?.rung ? humanize(approach.rung) : 'Human decision or undetermined'}{approach?.basis ? ` · ${approach.basis}` : ''}</p>
                {approach && approach.lowerRungsToRuleOut.length > 0 && <p>Confirm lower rungs are insufficient: {approach.lowerRungsToRuleOut.map(humanize).join(', ')}</p>}
                {match.configurationRequirements.length > 0 && <p>Configuration: {match.configurationRequirements.join(' ')}</p>}
                {match.requiredEvidence.length > 0 && <p>Required evidence: {match.requiredEvidence.join(' ')}</p>}
                {match.knownLimitations.length > 0 && <p>Limits: {match.knownLimitations.join(' ')}</p>}
                {match.unresolvedQuestions.length > 0 && <p>Open: {match.unresolvedQuestions.join(' ')}</p>}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <h3 className="text-xs font-semibold text-[var(--ef-text-primary)]">Validation before implementation</h3>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-[var(--ef-text-secondary)]">{plan.validationRequirements.map((item) => <li key={item}>{item}</li>)}</ul>
          <h3 className="mt-3 text-xs font-semibold text-[var(--ef-text-primary)]">Affected systems</h3>
          <p className="mt-1 text-xs text-[var(--ef-text-secondary)]">{plan.affectedSystems.length > 0 ? plan.affectedSystems.join(', ') : 'No existing component established by a catalogue match.'}</p>
        </div>
        <div>
          <h3 className="text-xs font-semibold text-[var(--ef-text-primary)]">Pinned evidence</h3>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-[var(--ef-text-secondary)]">
            {plan.supportingEvidence.map((item) => <li key={`${item.kind}:${item.id}`}>{humanize(item.kind)}: {item.detail} · {item.id}</li>)}
          </ul>
        </div>
      </div>
    </section>
  );
}
