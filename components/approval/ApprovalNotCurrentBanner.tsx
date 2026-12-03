import { AlertCircle } from 'lucide-react';
import type { ApprovalNotCurrentReason } from '@/lib/server/approvalEligibility';

/**
 * V1 A–D R-8: the project's last validation result no longer applies, so its
 * approval is not used (S4 `approvalEligibility`). Project Truth may already
 * show a newer source-bound correction; this states the run-level state beside
 * it instead of letting an older "validated" status stand. Presentation only.
 */
export function approvalNotCurrentText(reason: ApprovalNotCurrentReason | null): string {
  switch (reason) {
    case 'inputs_changed':
      return 'Documents, corrections or settings changed after the last validation, so its result and approval no longer apply.';
    case 'run_not_complete':
    case 'snapshot_without_run':
      return 'The last approval is not backed by a completed validation run, so it is not used.';
    case 'inputs_unavailable':
      return 'Validation cannot run on the current documents (it is paused, or its inputs could not be read), so the last approval is not used.';
    case 'read_failed':
      return 'The current validation inputs could not be read, so the last approval is not used.';
    case 'inputs_unfenced':
      return 'The last validation ran before approval writes were fenced to its inputs, so its approval is not used.';
    case 'snapshot_project_mismatch':
    case 'run_project_mismatch':
      return 'The stored approval does not belong to this project\'s validation, so it is not used.';
    default:
      return 'The last validation result is not current, so its approval is not used.';
  }
}

export const APPROVAL_NOT_CURRENT_ACTION =
  'Open the Validator and revalidate. If validation is paused, it names the document and the fields to correct.';

export function ApprovalNotCurrentBanner({ projectId, reason }: {
  projectId: string;
  reason: ApprovalNotCurrentReason | null;
}) {
  return (
    <div className="rounded-lg border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning-soft)] px-4 py-3"
      data-testid="approval-not-current">
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-[var(--ef-warning)]" />
        <div className="min-w-0 flex-1 text-sm">
          <h3 className="mb-1 font-semibold">Validation not current</h3>
          <p>{approvalNotCurrentText(reason)}</p>
          <p className="mt-1">{APPROVAL_NOT_CURRENT_ACTION}</p>
          <a className="mt-2 inline-block font-semibold underline"
            href={`/platform/projects/${encodeURIComponent(projectId)}?activeTab=validator#project-validator`}>
            Open the Validator
          </a>
        </div>
      </div>
    </div>
  );
}
