'use client';

// Operator improvement reports (ForgeWing improvement intake).
// Origin: the uncommitted panel in the forgewing-general worktree (feb1f42),
// brought onto this branch for G-5 with the customer-approved disclosure step.
// G-5: the original statement stays in the organization. Platform staff see a
// report's text only if the operator explicitly approves a shareable proposal,
// which may be edited or redacted first. Without one, the report can be triaged
// but never routed to engineering.

import { useState } from 'react';
import { supabase } from '@/lib/supabaseClient';

export type ProvisionalImprovementKind = 'defect' | 'feature' | 'workflow' | 'support';
export type ImprovementRequestKind = 'defect' | 'enhancement' | 'unsure';

const KIND_LABELS: Record<ProvisionalImprovementKind, string> = {
  defect: 'Defect',
  feature: 'Feature request',
  workflow: 'Workflow improvement',
  support: 'Support or unsure',
};

export function requestKindFor(kind: ProvisionalImprovementKind): ImprovementRequestKind {
  return kind === 'defect' ? 'defect' : kind === 'support' ? 'unsure' : 'enhancement';
}

export const PLATFORM_DISCLOSURE_NOTICE = 'Authorized EightForge platform staff will be able to read the approved improvement proposal. Your original statement remains within your organization.';

export type ApprovedDisclosure = Readonly<{ approvedText: string; approvedTextDigestSha256: string }>;

/** SHA-256 (hex) of the exact text shown for approval; the server re-derives and compares it. */
export async function disclosureDigest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function novelImprovementBody(preview: Readonly<{
  statement: string;
  kind: ProvisionalImprovementKind;
  idempotencyKey: string;
}>, disclosure: ApprovedDisclosure | null = null): Readonly<{
  statement: string; requestKind: ImprovementRequestKind; idempotencyKey: string; confirmed: true;
  disclosure?: ApprovedDisclosure & { approvedForPlatformStaff: true };
}> {
  return { statement: preview.statement, requestKind: requestKindFor(preview.kind),
    idempotencyKey: preview.idempotencyKey, confirmed: true,
    ...(disclosure ? { disclosure: { ...disclosure, approvedForPlatformStaff: true as const } } : {}) };
}

type Signal = {
  signalId: string;
  kind: string;
  summary: string;
  occurrences: number;
  documents: number;
  projects: number;
  payload: { recordRefs: string[] };
  orchestratorHref: string | null;
};

type ReadBounds = {
  projectsRead: number;
  maxProjects: number;
  projectsTruncated: boolean;
  overridesRead: number;
  maxOverrides: number;
  overridesTruncated: boolean;
};

type SignalReport = { signals: Signal[]; readBounds: ReadBounds };

type Submission = {
  id: string;
  source: 'existing' | 'novel';
  requestId?: string;
  proposalShared?: boolean;
  alreadySubmitted?: boolean;
  /** G-4: an equivalent report was already open in this project; nothing new was written. */
  alreadyReported?: boolean;
  /** G-4: this report reopens an equivalent one that was closed or deployed. */
  recurrence?: boolean;
  /** The current approved proposal this operator saw, for an explicit revision. */
  disclosureId?: string;
  disclosureRevision?: number;
  sharedText?: string;
};

/**
 * What the operator is told about sharing after confirming. A repeat of a
 * report already on file changes nothing about the earlier report's sharing,
 * so it must not claim that nothing was shared.
 */
export function novelSubmissionSharingNotice(submission: Readonly<{ proposalShared?: boolean; alreadySubmitted?: boolean;
  alreadyReported?: boolean; recurrence?: boolean }>): string {
  if (submission.alreadyReported) {
    return 'An equivalent report is already open for this project, so this one was not added again and nothing new was shared. '
      + 'Its review continues on the open report identified below.';
  }
  if (submission.alreadySubmitted && !submission.proposalShared) {
    return 'This report was already on file with the same text, so nothing new was submitted or shared. Whatever you chose for it when it was first sent still applies.';
  }
  const recurrence = submission.recurrence
    ? 'An equivalent earlier report was already closed or deployed, so this was filed as a new report linked to it. '
    : '';
  return recurrence + (submission.proposalShared
    ? 'Approved proposal shared with authorized EightForge platform staff. Your original statement stayed within your organization.'
    : 'No proposal was shared. Platform staff can see only that a report exists; it cannot be routed to engineering.');
}

/** G-4 (D-G4-2): the request body for an explicitly approved replacement proposal. */
export function proposalRevisionBody(params: Readonly<{ requestId: string; supersedesDisclosureId: string;
  approvedText: string; approvedTextDigestSha256: string }>): Record<string, unknown> {
  return { requestId: params.requestId, supersedesDisclosureId: params.supersedesDisclosureId,
    approvedText: params.approvedText, approvedTextDigestSha256: params.approvedTextDigestSha256,
    approvedForPlatformStaff: true };
}

/**
 * Revising a shared proposal needs its own explicit approval; editing resets
 * it, and the earlier approval is kept unchanged as history.
 */
export function ProposalRevision({ sharedText, revision, busy, onApprove }: {
  sharedText: string;
  revision: number;
  busy: boolean;
  onApprove: (text: string) => void;
}) {
  const [text, setText] = useState(sharedText);
  const [approved, setApproved] = useState(false);
  const unchanged = text === sharedText;
  const blank = !text.trim();
  return (
    <div className="space-y-1 border-t border-[#2F3B52]/70 pt-2">
      <label className="block text-[11px] font-semibold text-[#CBD5E1]" htmlFor="forgewing-improvement-revise">
        Revise the shared proposal (current revision {revision})
      </label>
      <textarea id="forgewing-improvement-revise" value={text} maxLength={2000} rows={3}
        onChange={(event) => { setText(event.target.value); setApproved(false); }}
        className="w-full rounded-sm border border-[#2F3B52] bg-[#0B1020] px-3 py-2 text-sm text-[#E5EDF7]" />
      <p className="text-[11px] text-[#94A3B8]">Revision {revision} stays on record unchanged. A revision is shared only after you approve it, and platform review then uses the new revision.</p>
      <label className="flex items-start gap-2 text-[11px] text-[#E5EDF7]">
        <input type="checkbox" checked={approved} disabled={blank || unchanged} onChange={(event) => setApproved(event.target.checked)} />
        <span>I approve sharing exactly this revised proposal with authorized EightForge platform staff for improvement triage.</span>
      </label>
      <button type="button" disabled={busy || !approved || blank || unchanged} onClick={() => onApprove(text)}
        className="rounded-sm border border-[#A78BFA]/50 bg-[#7C3AED]/15 px-3 py-2 text-[11px] font-bold text-[#DDD6FE] disabled:opacity-50">
        {busy ? 'Saving…' : 'Approve revised proposal'}
      </button>
    </div>
  );
}

type SubmissionStatus = {
  ok: true;
  submission: { id: string; signalKind: string; submittedAt: string };
  triage: { disposition: string; version: number } | null;
  engineeringReviews: Array<{
    recommendationId: string;
    disposition: string;
    reviewVersion: number;
    linear: { status: string; issueIdentifier: string } | null;
  }>;
};

type ApiError = { error?: string; code?: string; status?: string; submissionId?: string; requestId?: string };

export function improvementErrorMessage(status: number, payload: ApiError, fallback: string): string {
  if (status === 401) return 'Sign in again to continue.';
  if (status === 403) return 'Your account is not a member of this project\'s organization, so this request cannot be submitted.';
  if (status === 409) return 'The evidence or request changed. Refresh and review it before submitting again.';
  return typeof payload.error === 'string' && payload.error.length > 0 ? payload.error : fallback;
}

async function bearerToken(): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Sign in again to continue.');
  return session.access_token;
}

async function apiJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const token = await bearerToken();
  const response = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const payload = (await response.json().catch(() => ({}))) as ApiError;
  if (!response.ok) throw new Error(improvementErrorMessage(response.status, payload, 'Improvement request failed.'));
  return payload;
}

function SignalPreview({ signal, readBounds, busy, onConfirm }: {
  signal: Signal;
  readBounds: ReadBounds;
  busy: boolean;
  onConfirm: () => void;
}) {
  return (
    <div className="space-y-2 rounded-sm border border-[#7C3AED]/50 bg-[#16172D] px-3 py-3">
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#C4B5FD]">Review existing signal</p>
      <p className="text-sm text-[#E5EDF7]">{signal.summary}</p>
      <p className="text-xs text-[#CBD5E1]">Code: <span className="font-mono">{signal.kind}</span> · {signal.occurrences} occurrences · {signal.documents} documents · {signal.projects} projects</p>
      <p className="text-[11px] text-[#94A3B8]">Read {readBounds.projectsRead} of up to {readBounds.maxProjects} projects and {readBounds.overridesRead} of up to {readBounds.maxOverrides} overrides.
        {readBounds.projectsTruncated || readBounds.overridesTruncated ? ' Counts may be incomplete because the read reached a limit.' : ''}</p>
      <div>
        <p className="text-[11px] font-semibold text-[#CBD5E1]">Evidence references sent for review</p>
        {signal.payload.recordRefs.length === 0 ? <p className="text-[11px] text-[#94A3B8]">No typed references in this signal.</p> : (
          <ul className="mt-1 space-y-1 text-[10px] text-[#94A3B8]">
            {signal.payload.recordRefs.map((reference) => <li key={reference} className="break-all font-mono">{reference}</li>)}
          </ul>
        )}
      </div>
      <p className="text-[11px] text-[#94A3B8]">Submitting sends this coded signal for platform triage. It does not approve a change or start engineering work. The server checks the current signal again.</p>
      <button type="button" disabled={busy} onClick={onConfirm}
        className="rounded-sm border border-[#A78BFA]/50 bg-[#7C3AED]/15 px-3 py-2 text-[11px] font-bold text-[#DDD6FE] disabled:opacity-50">
        {busy ? 'Submitting…' : 'Confirm signal submission'}
      </button>
    </div>
  );
}

export function NovelImprovementPreview({ preview, busy, onConfirm, onEdit }: {
  preview: Readonly<{ statement: string; kind: ProvisionalImprovementKind; idempotencyKey: string }>;
  busy: boolean;
  onConfirm: (shareText: string | null) => void;
  onEdit: () => void;
}) {
  const [shareText, setShareText] = useState(preview.statement);
  const [approved, setApproved] = useState(false);
  const shareBlank = !shareText.trim();
  return (
    <div className="space-y-2 rounded-sm border border-[#7C3AED]/50 bg-[#16172D] px-3 py-3">
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#C4B5FD]">Review new report</p>
      <p className="text-[11px] text-[#94A3B8]">Provisional kind: {KIND_LABELS[preview.kind]} · Submitted category: {requestKindFor(preview.kind)}</p>
      <p className="text-[11px] font-semibold text-[#CBD5E1]">Your statement (stays within your organization)</p>
      <p className="whitespace-pre-wrap text-sm text-[#E5EDF7]">{preview.statement}</p>
      <div className="space-y-1 border-t border-[#2F3B52]/70 pt-2">
        <label className="block text-[11px] font-semibold text-[#CBD5E1]" htmlFor="forgewing-improvement-share">
          Shareable improvement proposal. Edit or remove anything that should not leave your organization.
        </label>
        <textarea id="forgewing-improvement-share" value={shareText} maxLength={2000} rows={3}
          onChange={(event) => { setShareText(event.target.value); setApproved(false); }}
          className="w-full rounded-sm border border-[#2F3B52] bg-[#0B1020] px-3 py-2 text-sm text-[#E5EDF7]" />
        <p className="text-[11px] text-[#94A3B8]">{PLATFORM_DISCLOSURE_NOTICE} It is not shared with any AI provider by this approval.</p>
        <label className="flex items-start gap-2 text-[11px] text-[#E5EDF7]">
          <input type="checkbox" checked={approved} disabled={shareBlank} onChange={(event) => setApproved(event.target.checked)} />
          <span>I approve sharing exactly this proposal with authorized EightForge platform staff for improvement triage.</span>
        </label>
        {!approved ? <p className="text-[11px] text-[#FBBF24]">Without an approved proposal, platform staff can see only that a report exists. It cannot be routed to engineering.</p> : null}
      </div>
      <p className="text-[11px] text-[#94A3B8]">This is your report for human triage, not a verified defect, approved feature, or instruction to change project truth.</p>
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={onEdit} className="rounded-sm border border-[#2F3B52] px-3 py-2 text-[11px] text-[#CBD5E1]">Edit</button>
        <button type="button" disabled={busy} onClick={() => onConfirm(approved && !shareBlank ? shareText : null)}
          className="rounded-sm border border-[#A78BFA]/50 bg-[#7C3AED]/15 px-3 py-2 text-[11px] font-bold text-[#DDD6FE] disabled:opacity-50">
          {busy ? 'Submitting…' : approved ? 'Confirm report and approved proposal' : 'Confirm report without sharing'}
        </button>
      </div>
    </div>
  );
}

/**
 * A draft ForgeWing prepared from the operator's own words (G-1.3). It only
 * opens and fills the form: review, the disclosure choice and confirmation
 * stay with the operator, exactly as for a report typed by hand.
 */
export type ImprovementDraft = Readonly<{ statement: string; kind: ProvisionalImprovementKind; nonce: number }>;

export function ImprovementRequestPanel({ projectId, draft = null }: { projectId: string; draft?: ImprovementDraft | null }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<SignalReport | null>(null);
  const [selectedSignalId, setSelectedSignalId] = useState<string | null>(null);
  const [kind, setKind] = useState<ProvisionalImprovementKind>('defect');
  const [statement, setStatement] = useState('');
  const [preview, setPreview] = useState<Readonly<{ statement: string; kind: ProvisionalImprovementKind; idempotencyKey: string }> | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [status, setStatus] = useState<SubmissionStatus | null>(null);
  const [appliedDraft, setAppliedDraft] = useState<number | null>(null);

  if (draft && draft.nonce !== appliedDraft) {
    setAppliedDraft(draft.nonce);
    setOpen(true);
    setKind(draft.kind);
    setStatement(draft.statement.slice(0, 2000));
    setPreview(null);
    setError(null);
  }

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await task(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Improvement request failed.'); }
    finally { setBusy(false); }
  }

  function discover() {
    void run(async () => {
      const loaded = await apiJson('/api/internal/forgewing-friction') as SignalReport;
      if (!Array.isArray(loaded.signals) || !loaded.readBounds) throw new Error('Signal report is unavailable.');
      setReport(loaded);
      setSelectedSignalId(null);
    });
  }

  function confirmSignal(signalId: string) {
    void run(async () => {
      const result = await apiJson('/api/internal/forgewing-friction/submissions', {
        method: 'POST', body: JSON.stringify({ signalId }),
      }) as { status: string; submissionId: string };
      if (!result.submissionId) throw new Error('Submission status is unavailable.');
      setSubmission({ id: result.submissionId, source: 'existing' });
      setSelectedSignalId(null);
      setStatus(null);
    });
  }

  function reviewNovel() {
    const trimmed = statement.trim();
    if (!trimmed) { setError('Describe the issue or idea before reviewing it.'); return; }
    setError(null);
    setPreview({ statement: trimmed, kind, idempotencyKey: crypto.randomUUID() });
  }

  function confirmNovel(shareText: string | null) {
    if (!preview) return;
    void run(async () => {
      const disclosure = shareText === null ? null
        : { approvedText: shareText, approvedTextDigestSha256: await disclosureDigest(shareText) };
      const result = await apiJson(`/api/projects/${encodeURIComponent(projectId)}/improvements`, {
        method: 'POST', body: JSON.stringify(novelImprovementBody(preview, disclosure)),
      }) as { status: string; outcome?: string; submissionId: string; requestId: string;
        disclosure: { status: string; disclosureId: string; revision: number } | null };
      if (!result.submissionId) throw new Error('Submission status is unavailable.');
      setSubmission({ id: result.submissionId, source: 'novel', requestId: result.requestId,
        proposalShared: result.disclosure != null, alreadySubmitted: result.status === 'already_submitted',
        alreadyReported: result.status === 'already_reported', recurrence: result.outcome === 'recurrence',
        ...(result.disclosure && shareText !== null ? { disclosureId: result.disclosure.disclosureId,
          disclosureRevision: result.disclosure.revision, sharedText: shareText } : {}) });
      setStatus(null);
      setPreview(null);
      setStatement('');
    });
  }

  function reviseProposal(text: string) {
    const current = submission;
    if (!current?.requestId || !current.disclosureId) return;
    const requestId = current.requestId;
    const supersedesDisclosureId = current.disclosureId;
    void run(async () => {
      const result = await apiJson(`/api/projects/${encodeURIComponent(projectId)}/improvements/proposal`, {
        method: 'POST', body: JSON.stringify(proposalRevisionBody({ requestId, supersedesDisclosureId,
          approvedText: text, approvedTextDigestSha256: await disclosureDigest(text) })),
      }) as { status: string; disclosure?: { disclosureId: string; revision: number } };
      if (!result.disclosure) throw new Error('The revised proposal could not be confirmed.');
      setSubmission({ ...current, proposalShared: true, disclosureId: result.disclosure.disclosureId,
        disclosureRevision: result.disclosure.revision, sharedText: text });
    });
  }

  function refreshStatus() {
    if (!submission) return;
    void run(async () => {
      const params = new URLSearchParams({ submissionId: submission.id });
      const result = await apiJson(`/api/internal/improvement-signals/status?${params}`) as SubmissionStatus;
      if (!result.ok || !result.submission) throw new Error('Submission status is unavailable.');
      setStatus(result);
    });
  }

  const selectedSignal = report?.signals.find((item) => item.signalId === selectedSignalId) ?? null;

  return (
    <section className="border-t border-[#2F3B52]/70 pt-3">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#C4B5FD]">
        {open ? 'Hide improvement reports' : 'Report a product issue or idea'}
      </button>
      {open ? <div className="mt-3 space-y-4">
        <p className="text-[11px] text-[#94A3B8]">Use persisted evidence to submit an existing signal, or describe a new issue for human review. These controls work without AI investigation.</p>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[#E5EDF7]">Existing evidence signals</h4>
            <button type="button" disabled={busy} onClick={discover} className="rounded-sm border border-[#2F3B52] px-2 py-1 text-[11px] text-[#CBD5E1] disabled:opacity-50">
              {report ? 'Refresh signals' : 'Find signals'}
            </button>
          </div>
          {report && report.signals.length === 0 ? <p className="text-[11px] text-[#94A3B8]">No current signals were found in the bounded report. This does not rule out a new issue.</p> : null}
          {report && report.signals.length > 0 ? <ul className="space-y-1">
            {report.signals.map((signal) => <li key={signal.signalId}>
              <button type="button" disabled={busy} onClick={() => setSelectedSignalId(signal.signalId)}
                aria-pressed={selectedSignalId === signal.signalId}
                className="w-full rounded-sm border border-[#2F3B52] px-3 py-2 text-left text-[11px] text-[#CBD5E1] disabled:opacity-50">
                {signal.summary} <span className="text-[#94A3B8]">({signal.occurrences} occurrences)</span>
              </button>
            </li>)}
          </ul> : null}
          {selectedSignal && report ? <SignalPreview signal={selectedSignal} readBounds={report.readBounds}
            busy={busy} onConfirm={() => confirmSignal(selectedSignal.signalId)} /> : null}
        </div>

        <div className="space-y-2 border-t border-[#2F3B52]/70 pt-3">
          <h4 className="text-xs font-semibold text-[#E5EDF7]">Describe a new issue or idea</h4>
          {!preview ? <>
            <label className="block text-[11px] text-[#CBD5E1]" htmlFor="forgewing-improvement-kind">Provisional kind</label>
            <select id="forgewing-improvement-kind" value={kind} onChange={(event) => setKind(event.target.value as ProvisionalImprovementKind)}
              className="w-full rounded-sm border border-[#2F3B52] bg-[#0B1020] px-3 py-2 text-sm text-[#E5EDF7]">
              {(Object.keys(KIND_LABELS) as ProvisionalImprovementKind[]).map((value) => <option key={value} value={value}>{KIND_LABELS[value]}</option>)}
            </select>
            <label className="block text-[11px] text-[#CBD5E1]" htmlFor="forgewing-improvement-statement">What happened or what would help?</label>
            <textarea id="forgewing-improvement-statement" value={statement} maxLength={2000}
              onChange={(event) => setStatement(event.target.value)} rows={3}
              className="w-full rounded-sm border border-[#2F3B52] bg-[#0B1020] px-3 py-2 text-sm text-[#E5EDF7]" />
            <button type="button" disabled={busy || !statement.trim()} onClick={reviewNovel}
              className="rounded-sm border border-[#2F3B52] px-3 py-2 text-[11px] font-semibold text-[#CBD5E1] disabled:opacity-50">Review report</button>
          </> : <NovelImprovementPreview preview={preview} busy={busy} onEdit={() => setPreview(null)} onConfirm={confirmNovel} />}
        </div>

        {error ? <p role="alert" className="rounded-sm border border-[#EF4444]/40 bg-[#7F1D1D]/20 px-3 py-2 text-[11px] text-[#FCA5A5]">{error}</p> : null}
        {submission ? <div className="space-y-2 rounded-sm border border-[#2F3B52] px-3 py-3 text-[11px] text-[#CBD5E1]">
          <p>Submitted for human triage. No project fact, approval, engineering change, or external ticket was created by this confirmation.</p>
          {submission.source === 'novel' ? <p>{novelSubmissionSharingNotice(submission)}</p> : null}
          <p>Submission <span className="font-mono">{submission.id}</span>{submission.requestId ? <> · Request <span className="font-mono">{submission.requestId}</span></> : null}</p>
          {submission.source === 'novel' && submission.disclosureId && submission.sharedText !== undefined ? (
            <ProposalRevision key={submission.disclosureId} sharedText={submission.sharedText}
              revision={submission.disclosureRevision ?? 1} busy={busy} onApprove={reviseProposal} />
          ) : null}
          <button type="button" disabled={busy} onClick={refreshStatus} className="rounded-sm border border-[#2F3B52] px-2 py-1 text-[#DDD6FE] disabled:opacity-50">Refresh status</button>
          {status ? <div aria-live="polite" className="space-y-1">
            <p>Submitted {status.submission.submittedAt} · {status.submission.signalKind}</p>
            <p>Platform triage: {status.triage ? `${status.triage.disposition} (v${status.triage.version})` : 'awaiting review'}</p>
            {status.engineeringReviews.map((review) => <p key={review.recommendationId}>
              Engineering review: {review.disposition} (v{review.reviewVersion})
              {review.linear ? ` · Linear ${review.linear.issueIdentifier}: ${review.linear.status}` : ''}
            </p>)}
          </div> : null}
        </div> : null}
      </div> : null}
    </section>
  );
}
