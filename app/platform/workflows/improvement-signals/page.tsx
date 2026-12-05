'use client';

// Improvement signal triage (B8.3c).
//
// Deliberately narrow: the recent submissions, each with its latest triage and
// a form to record the next one. Authority is the existing platform-review
// allowlist, decided by the server on every request; this page only reflects
// it. Recording a triage executes nothing: routing to engineering makes a
// signal eligible for the existing Plan V2 path, nothing more. Routing records
// the Plan V2 classification the reviewer chooses; nothing derives it (B8.3d).
// The analysis control is the existing one; it never approves or projects.
// B8.4d: each submission also shows its recorded lifecycle and measurement
// evidence, with the human actions B8.4 defines (attest, measure, decide).
// G-5: an operator-reported improvement shows only the customer-approved
// proposal (never the original statement). Routing it to engineering needs that
// proposal and a reviewer-authored summary; without a proposal it can only be
// deferred, rejected or sent back as customer configuration.

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import ImprovementLifecyclePanel from '@/components/platform/ImprovementLifecyclePanel';
import { EngineeringEvidencePanel } from '@/components/platform/EngineeringEvidencePanel';
import RepositoryPlanRunControl from '@/components/platform/RepositoryPlanRunControl';
import {
  TRIAGE_CAPABILITY_SCOPES,
  TRIAGE_DISPOSITIONS,
  TRIAGE_PLAN_CLASSIFICATIONS,
  TRIAGE_SEMANTICS_DEFECT_CLASSES,
  triageRequiresDefectClass,
  triageRequiresPlanClassification,
  triageRequiresScope,
  triageRequiresReviewedSummary,
  triageReviewedSummaryError,
  triageShapeError,
  TRIAGE_REVIEWED_SUMMARY_MAX_CHARS,
  type TriageDisposition,
  type TriagePlanClassification,
} from '@/lib/improvementSignalTriageContract';
import { redirectIfUnauthorized } from '@/lib/redirectIfUnauthorized';
import { supabase } from '@/lib/supabaseClient';

type Payload = {
  counts?: { occurrences?: number; documents?: number; projects?: number };
  recordRefs?: string[];
  catalogueFingerprint?: string | null;
  requestKind?: string;
  evidenceRefs?: string[];
};
type ApprovedProposal = {
  approvedText: string;
  approvedTextDigestSha256: string;
  approvedAt: string;
  purpose: string;
  recipientScope: string;
  revision: number;
  supersedesDisclosureId: string | null;
};
const OPERATOR_KIND = 'operator_reported_improvement';
type QueueRow = {
  submissionId: string;
  organizationId: string;
  signalKind: string;
  signalCode: string;
  payload: Payload;
  readBounds: { projectsTruncated?: boolean; overridesTruncated?: boolean };
  submittedAt: string;
  latestTriage: {
    triageReviewId: string;
    triageVersion: number;
    disposition: TriageDisposition;
    capabilityScope: string | null;
    semanticsDefectClass: string | null;
    planClassification: TriagePlanClassification | null;
    rationale: string;
    reviewedAt: string;
    reviewedSummary: string | null;
  } | null;
  approvedProposal: ApprovedProposal | null;
  recurrenceOfSubmissionId: string | null;
  awaitingTriage: boolean;
};

type LoadState =
  | { kind: 'loading' }
  | { kind: 'forbidden' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; rows: QueueRow[]; token: string };

const LABEL: Record<string, string> = {
  route_to_engineering: 'Route to engineering',
  customer_config_or_mapping: 'Customer config or mapping',
  reject: 'Reject',
  defer: 'Defer',
  client_specific: 'Client-specific',
  workflow_specific: 'Workflow-specific',
  reusable_platform_capability: 'Reusable platform capability',
  wording_defect: 'Wording defect',
  rule_logic_defect: 'Rule-logic defect',
};

async function accessToken(): Promise<string | null> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token ?? null;
}

function TriageForm({ row, onRecorded }: { row: QueueRow; onRecorded: () => void }) {
  const router = useRouter();
  const operatorWithoutProposal = row.signalKind === OPERATOR_KIND && !row.approvedProposal;
  const [disposition, setDisposition] = useState<TriageDisposition>(operatorWithoutProposal ? 'defer' : 'route_to_engineering');
  const [reviewedSummary, setReviewedSummary] = useState('');
  const [scope, setScope] = useState('');
  const [defectClass, setDefectClass] = useState('');
  const [planClassification, setPlanClassification] = useState('');
  const [rationale, setRationale] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsScope = triageRequiresScope(disposition);
  const needsClass = triageRequiresDefectClass(row.signalKind, disposition);
  const needsPlan = triageRequiresPlanClassification(disposition);
  const needsSummary = triageRequiresReviewedSummary(row.signalKind, disposition);

  async function submit() {
    const capabilityScope = needsScope ? scope || null : null;
    const semanticsDefectClass = needsClass ? defectClass || null : null;
    const plan = needsPlan ? planClassification || null : null;
    const shape = triageShapeError({ signalKind: row.signalKind, disposition, capabilityScope, semanticsDefectClass,
      planClassification: plan });
    if (shape) { setError(shape.replaceAll('_', ' ')); return; }
    // G-5: routing an operator request needs the approved proposal and the
    // reviewer's own summary (D-1 contract); nothing is generated here.
    if (needsSummary && !row.approvedProposal) {
      setError('No customer-approved proposal: this request cannot be routed to engineering. Defer or reject it.');
      return;
    }
    const summaryText = needsSummary ? reviewedSummary : null;
    const summary = triageReviewedSummaryError({ signalKind: row.signalKind, disposition, reviewedSummary: summaryText });
    if (summary) { setError(summary.replaceAll('_', ' ')); return; }
    if (!rationale.trim()) { setError('rationale required'); return; }
    setSaving(true);
    setError(null);
    try {
      const token = await accessToken();
      if (!token) { router.replace('/login'); return; }
      const response = await fetch('/api/internal/improvement-signals/triage', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          submissionId: row.submissionId,
          expectedTriageVersion: row.latestTriage?.triageVersion ?? 0,
          disposition, capabilityScope, semanticsDefectClass, planClassification: plan, rationale,
          reviewedSummary: summaryText,
          reviewedDisclosureDigestSha256: needsSummary ? row.approvedProposal?.approvedTextDigestSha256 ?? null : null,
        }),
      });
      if (redirectIfUnauthorized(response, router.replace)) return;
      if (response.status === 409) { setError('Someone triaged this since you loaded it. Reload and review again.'); return; }
      if (!response.ok) {
        const failure = await response.json().catch(() => ({})) as { reason?: string };
        setError(`Triage not recorded (${response.status}${failure.reason ? `: ${failure.reason.replaceAll('_', ' ')}` : ''}).`);
        return;
      }
      onRecorded();
    } catch {
      setError('Triage not recorded.');
    } finally {
      setSaving(false);
    }
  }

  const select = 'w-full rounded border border-[var(--ef-border-subtle)] bg-transparent p-1.5 text-xs text-[var(--ef-text-primary)]';
  return (
    <div className="mt-3 grid gap-2 border-t border-[var(--ef-border-subtle)] pt-3 sm:grid-cols-3">
      <select aria-label="disposition" className={select} value={disposition}
        onChange={(event) => setDisposition(event.target.value as TriageDisposition)}>
        {TRIAGE_DISPOSITIONS.map((value) => <option key={value} value={value}>{LABEL[value]}</option>)}
      </select>
      {needsScope ? (
        <select aria-label="capability scope" className={select} value={scope} onChange={(event) => setScope(event.target.value)}>
          <option value="">Scope (required)</option>
          {TRIAGE_CAPABILITY_SCOPES.map((value) => <option key={value} value={value}>{LABEL[value]}</option>)}
        </select>
      ) : <span />}
      {needsClass ? (
        <select aria-label="semantics defect class" className={select} value={defectClass}
          onChange={(event) => setDefectClass(event.target.value)}>
          <option value="">Defect class (required)</option>
          {TRIAGE_SEMANTICS_DEFECT_CLASSES.map((value) => <option key={value} value={value}>{LABEL[value]}</option>)}
        </select>
      ) : <span />}
      {needsPlan ? (
        <select aria-label="plan classification" className={select} value={planClassification}
          onChange={(event) => setPlanClassification(event.target.value)}>
          <option value="">Plan classification (required)</option>
          {TRIAGE_PLAN_CLASSIFICATIONS.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      ) : null}
      {needsSummary ? (
        <label className="space-y-1 sm:col-span-3">
          <span className="block text-[11px] text-[var(--ef-text-muted)]">
            Reviewer summary for engineering: your own words, based only on the approved proposal above ({Array.from(reviewedSummary).length}/{TRIAGE_REVIEWED_SUMMARY_MAX_CHARS})
          </span>
          <textarea aria-label="reviewer summary" rows={3} value={reviewedSummary}
            onChange={(event) => setReviewedSummary(event.target.value)}
            disabled={!row.approvedProposal}
            placeholder={row.approvedProposal ? 'What should engineering investigate or change?' : 'Unavailable: no customer-approved proposal'}
            className="w-full rounded border border-[var(--ef-border-subtle)] bg-transparent p-2 text-xs text-[var(--ef-text-primary)] disabled:opacity-50" />
        </label>
      ) : null}
      <textarea aria-label="rationale" rows={2} maxLength={4000} value={rationale}
        onChange={(event) => setRationale(event.target.value)}
        placeholder="Rationale (required; immutable, stays platform-local)"
        className="rounded border border-[var(--ef-border-subtle)] bg-transparent p-2 text-xs text-[var(--ef-text-primary)] sm:col-span-3" />
      <div className="flex items-center gap-3 sm:col-span-3">
        <button type="button" disabled={saving} onClick={() => void submit()}
          className="rounded-md border border-[var(--ef-purple-primary-a40)] px-3 py-1.5 text-xs text-[var(--ef-text-primary)] hover:border-[var(--ef-purple-primary)] disabled:opacity-50">
          {saving ? 'Recording…' : row.latestTriage ? 'Record re-triage' : 'Record triage'}
        </button>
        {error ? <span className="text-xs text-[var(--ef-critical)]">{error}</span> : null}
      </div>
    </div>
  );
}

function OperatorProposal({ row }: { row: QueueRow }) {
  const evidence = row.payload.evidenceRefs?.length ?? 0;
  return (
    <section className="mt-3 space-y-2 rounded border border-[var(--ef-border-subtle)] p-3" aria-label="customer-approved proposal">
      <p className="text-[11px] text-[var(--ef-text-muted)]">
        Operator-reported {row.payload.requestKind ?? 'request'} · {evidence} supporting document reference{evidence === 1 ? '' : 's'} (digests only;
        document content stays in the customer workspace and is not shown here)
      </p>
      {row.recurrenceOfSubmissionId ? (
        <p className="text-[11px] text-[var(--ef-warning-soft)]">
          Reported again after an earlier equivalent request was closed or deployed
          (<span className="font-mono">{row.recurrenceOfSubmissionId.slice(0, 8)}…</span>): possible regression or incomplete repair.
        </p>
      ) : null}
      {row.approvedProposal ? (
        <>
          <p className="text-[11px] font-semibold text-[var(--ef-text-secondary)]">Customer-approved proposal</p>
          <p className="whitespace-pre-wrap text-sm text-[var(--ef-text-primary)]">{row.approvedProposal.approvedText}</p>
          <p className="text-[11px] text-[var(--ef-text-faint)]">
            Approved {new Date(row.approvedProposal.approvedAt).toLocaleString()} for EightForge platform staff ·
            {row.approvedProposal.revision > 1 ? ` revision ${row.approvedProposal.revision} (replaces an earlier approved proposal; routing binds to this one) ·` : ''}
            <span className="font-mono"> sha256 {row.approvedProposal.approvedTextDigestSha256.slice(0, 12)}…</span>
          </p>
        </>
      ) : (
        <p className="text-xs text-[var(--ef-warning-soft)]">
          No customer-approved proposal. The original statement stays with the customer and is not available here,
          so there is not enough evidence to route this to engineering. Defer or reject it.
        </p>
      )}
    </section>
  );
}

export default function ImprovementSignalTriagePage() {
  const router = useRouter();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [selectedSubmissionId, setSelectedSubmissionId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    const token = await accessToken();
    if (!token) {
      router.replace('/login');
      return;
    }
    try {
      const response = await fetch('/api/internal/improvement-signals/triage-queue', {
        headers: { authorization: `Bearer ${token}` },
      });
      if (redirectIfUnauthorized(response, router.replace)) return;
      if (response.status === 403) {
        setState({ kind: 'forbidden' });
        return;
      }
      if (!response.ok) {
        setState({ kind: 'error', message: `Queue unavailable (${response.status}).` });
        return;
      }
      const body = (await response.json()) as { rows?: QueueRow[] };
      const rows = body.rows ?? [];
      setState({ kind: 'ready', rows, token });
      setSelectedSubmissionId((current) =>
        current && rows.some((r) => r.submissionId === current)
          ? current
          : rows[0]?.submissionId ?? null,
      );
    } catch {
      setState({ kind: 'error', message: 'Queue unavailable.' });
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeRow =
    state.kind === 'ready'
      ? state.rows.find((r) => r.submissionId === selectedSubmissionId) ?? state.rows[0] ?? null
      : null;

  return (
    <div className="mx-auto max-w-[1480px] space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ef-text-secondary)]">
            Platform Owner Only
          </span>
          <span className="inline-flex rounded-full border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ef-success)]">
            Implemented: Triage &amp; Plan V2
          </span>
          <span className="inline-flex rounded-full border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ef-warning)]">
            Controlled Investigation UI: Proposed Future
          </span>
        </div>
        <h1 className="ef-display text-[24px] font-bold tracking-tight text-[var(--ef-text-primary)]">
          Engineering Intelligence &amp; Improvement Signal Triage
        </h1>
        <p className="max-w-3xl text-[13.5px] text-[var(--ef-text-secondary)]">
          Friction signals organizations submitted as allowlisted metadata only. Triage decides where each signal routes without executing code automatically.
        </p>
      </header>

      {state.kind === 'loading' ? (
        <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
          <div className="ef-precision-card space-y-3 p-4">
            <div className="ef-skeleton h-14 w-full" />
            <div className="ef-skeleton h-14 w-full" />
            <div className="ef-skeleton h-14 w-full" />
          </div>
          <div className="ef-precision-card space-y-3 p-5">
            <div className="ef-skeleton h-6 w-64" />
            <div className="ef-skeleton h-32 w-full" />
          </div>
        </div>
      ) : null}

      {state.kind === 'forbidden' ? (
        <div className="ef-precision-card p-5">
          <p className="text-[14px] font-semibold text-[var(--ef-text-primary)]">Review access required</p>
          <p className="mt-1 text-[13px] text-[var(--ef-text-muted)]">
            Improvement signal triage is restricted to allowlisted platform reviewers.
          </p>
        </div>
      ) : null}

      {state.kind === 'error' ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] p-4">
          <p className="text-[13.5px] font-medium text-[var(--ef-critical)]">{state.message}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 rounded-lg border border-[var(--ef-critical-a30)] bg-[var(--ef-background-secondary)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ef-critical)]"
          >
            Retry
          </button>
        </div>
      ) : null}

      {state.kind === 'ready' && state.rows.length === 0 ? (
        <div className="ef-precision-card p-6">
          <p className="text-[14px] font-semibold text-[var(--ef-text-primary)]">No signals submitted.</p>
          <p className="mt-1 text-[13px] text-[var(--ef-text-muted)]">
            Allowlisted friction signals and customer-approved improvement proposals will appear here.
          </p>
        </div>
      ) : null}

      {/* Master-Detail Engineering Signal Workbench (Fixes F-18 5,000px inline scroll) */}
      {state.kind === 'ready' && state.rows.length > 0 && activeRow ? (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(300px,370px)_minmax(0,1fr)]">
          {/* Left Master Queue */}
          <aside className="ef-precision-card overflow-hidden lg:sticky lg:top-5">
            <div className="border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-4 py-3">
              <p className="text-[13px] font-semibold text-[var(--ef-text-primary)]">
                Signal Queue ({state.rows.length})
              </p>
              <p className="text-[11.5px] text-[var(--ef-text-muted)]">
                Select a signal to inspect evidence, Plan V2 status, and triage controls.
              </p>
            </div>
            <ul className="max-h-[calc(100vh-14rem)] divide-y divide-[var(--ef-border-subtle-a60)] overflow-y-auto">
              {state.rows.map((row) => {
                const selected = row.submissionId === activeRow.submissionId;
                return (
                  <li key={row.submissionId}>
                    <button
                      type="button"
                      onClick={() => setSelectedSubmissionId(row.submissionId)}
                      className={`w-full border-l-[3px] px-4 py-3 text-left transition ${
                        selected
                          ? 'border-l-[var(--ef-purple-primary)] bg-[var(--ef-purple-primary-a12)]'
                          : 'border-l-transparent hover:bg-[var(--ef-surface-hover)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="ef-tabular truncate text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
                          {row.signalCode}
                        </span>
                        <span className="shrink-0 rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ef-text-secondary)]">
                          {row.latestTriage
                            ? `${LABEL[row.latestTriage.disposition]} (v${row.latestTriage.triageVersion})`
                            : 'Awaiting triage'}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-[12px] text-[var(--ef-text-muted)]">
                        {row.signalKind}
                      </p>
                      <p className="ef-tabular mt-1 text-[11px] text-[var(--ef-text-faint)]">
                        {new Date(row.submittedAt).toLocaleString()}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          {/* Right Detail Workbench */}
          <section className="ef-precision-card space-y-5 p-5">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--ef-border-subtle-a80)] pb-4">
              <div className="min-w-0">
                <p className="ef-tabular text-[16px] font-bold text-[var(--ef-text-primary)]">
                  {activeRow.signalCode}
                  <span className="ml-2 font-sans text-[12.5px] font-normal text-[var(--ef-text-muted)]">
                    {activeRow.signalKind}
                  </span>
                </p>
                <p className="mt-1 text-[12px] text-[var(--ef-text-muted)]">
                  Organization <span className="ef-tabular">{activeRow.organizationId}</span> · Submitted{' '}
                  {new Date(activeRow.submittedAt).toLocaleString()}
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] px-3 py-1 text-[12px] font-semibold text-[var(--ef-purple-accent)]">
                {activeRow.latestTriage
                  ? `${LABEL[activeRow.latestTriage.disposition]} (v${activeRow.latestTriage.triageVersion})`
                  : 'Awaiting triage'}
              </span>
            </div>

            {activeRow.signalKind === OPERATOR_KIND ? <OperatorProposal row={activeRow} /> : null}

            <div
              className="flex flex-wrap gap-3 text-[12px] text-[var(--ef-text-secondary)]"
              hidden={activeRow.signalKind === OPERATOR_KIND}
            >
              <span className="ef-evidence-chip">{activeRow.payload.counts?.occurrences ?? 0} occurrences</span>
              <span className="ef-evidence-chip">{activeRow.payload.counts?.documents ?? 0} documents</span>
              <span className="ef-evidence-chip">{activeRow.payload.counts?.projects ?? 0} projects</span>
              <span className="ef-evidence-chip">{activeRow.payload.recordRefs?.length ?? 0} record refs</span>
              {activeRow.readBounds.projectsTruncated || activeRow.readBounds.overridesTruncated ? (
                <span className="rounded-full border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--ef-warning)]">
                  Read truncated: counts may be low
                </span>
              ) : null}
            </div>

            {activeRow.latestTriage ? (
              <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] p-3.5 text-[12.5px] text-[var(--ef-text-secondary)]">
                <p className="font-semibold text-[var(--ef-text-primary)]">Latest Recorded Triage</p>
                <p className="mt-1">
                  {[activeRow.latestTriage.capabilityScope, activeRow.latestTriage.semanticsDefectClass]
                    .filter(Boolean)
                    .map((value) => LABEL[value as string])
                    .concat(
                      activeRow.latestTriage.planClassification
                        ? [`Plan ${activeRow.latestTriage.planClassification}`]
                        : [],
                    )
                    .join(' · ')}
                  {activeRow.latestTriage.capabilityScope || activeRow.latestTriage.semanticsDefectClass
                    ? ' — '
                    : ''}
                  {activeRow.latestTriage.rationale}
                </p>
                {activeRow.latestTriage.reviewedSummary ? (
                  <p className="mt-1.5 text-[var(--ef-text-primary)]">
                    Reviewer summary: {activeRow.latestTriage.reviewedSummary}
                  </p>
                ) : null}
              </div>
            ) : null}

            {activeRow.latestTriage?.disposition === 'route_to_engineering' &&
            activeRow.latestTriage.planClassification ? (
              <div className="ef-fw-surface p-4">
                <RepositoryPlanRunControl
                  accessToken={state.token}
                  request={{
                    triageReviewId: activeRow.latestTriage.triageReviewId,
                    triageVersion: activeRow.latestTriage.triageVersion,
                    classification: activeRow.latestTriage.planClassification,
                  }}
                />
              </div>
            ) : null}

            <ImprovementLifecyclePanel
              key={`lifecycle-${activeRow.submissionId}`}
              submissionId={activeRow.submissionId}
              accessToken={state.token}
            />

            <details className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] overflow-hidden" open>
              <summary className="cursor-pointer list-none px-4 py-3 text-[12.5px] font-semibold text-[var(--ef-text-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]">
                Content-Addressed Engineering Evidence &amp; SHA-256 Refs
              </summary>
              <div className="border-t border-[var(--ef-border-subtle-a80)] p-4">
                <EngineeringEvidencePanel
                  key={`evidence-${activeRow.submissionId}`}
                  submissionId={activeRow.submissionId}
                  accessToken={state.token}
                />
              </div>
            </details>

            <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-4">
              <p className="mb-1 text-[13px] font-semibold text-[var(--ef-text-primary)]">
                {activeRow.latestTriage ? 'Record Re-Triage' : 'Record Triage Disposition'}
              </p>
              <TriageForm
                key={`triage-${activeRow.submissionId}`}
                row={activeRow}
                onRecorded={() => void load()}
              />
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
