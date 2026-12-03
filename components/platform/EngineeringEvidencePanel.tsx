'use client';

// Engineering evidence references on one improvement submission (Phase B).
// Platform owner surface. A reference names a qualification manifest, case,
// verifier assertion, run artifact or acceptance report by hash; EightForge
// never stores the artifact, so each reference shows its identity, whether it
// still verifies, and what to do to inspect the artifact itself. Evidence here
// is engineering evidence only, never project truth.

import { useCallback, useEffect, useState } from 'react';

export const ENGINEERING_EVIDENCE_KINDS = [
  'qualification_manifest', 'qualification_case', 'verifier_assertion', 'run_artifact', 'acceptance_report',
] as const;

export type EngineeringEvidenceView = {
  refId: string;
  verification: 'verified' | 'invalid_shape' | 'digest_mismatch';
  kind: string;
  refDigestSha256: string;
  attachedBy: string;
  attachedAt: string;
  ref: { identity: Record<string, unknown> } | null;
  artifact: { status: 'unavailable'; reason: string; action: string };
};

const VERIFICATION_LABEL: Record<EngineeringEvidenceView['verification'], string> = {
  verified: 'Reference verifies',
  invalid_shape: 'Stored reference no longer matches the contract: do not rely on it',
  digest_mismatch: 'Stored digest does not match the identity: do not rely on it',
};

/** The identity shown for a reference; nothing beyond the hashes and ids it already carries. Pure. */
export function evidenceIdentityLines(view: EngineeringEvidenceView): string[] {
  if (!view.ref) return [];
  return Object.entries(view.ref.identity).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}: ${String(value)}`);
}

export function EngineeringEvidenceList({ refs }: { refs: readonly EngineeringEvidenceView[] }) {
  if (refs.length === 0) return <p className="text-xs text-[var(--ef-text-muted)]">No engineering evidence attached.</p>;
  return (
    <ul className="space-y-2">
      {refs.map((view) => (
        <li key={view.refId} className="rounded border border-[var(--ef-border-subtle)] p-2 text-xs">
          <p className="font-semibold">{view.kind.replaceAll('_', ' ')} · <span className="font-mono">{view.refDigestSha256.slice(0, 12)}…</span></p>
          <p className={view.verification === 'verified' ? 'text-[var(--ef-text-muted)]' : 'font-semibold text-red-400'}>
            {VERIFICATION_LABEL[view.verification]}
          </p>
          {evidenceIdentityLines(view).map((line) => <p key={line} className="font-mono break-all">{line}</p>)}
          <p className="text-[var(--ef-text-muted)]">Attached by <span className="font-mono">{view.attachedBy.slice(0, 8)}…</span> at {view.attachedAt}</p>
          <p className="mt-1 text-[var(--ef-text-muted)]">Artifact not stored in EightForge. {view.artifact.action}</p>
        </li>
      ))}
    </ul>
  );
}

export function EngineeringEvidencePanel({ submissionId, accessToken }: { submissionId: string; accessToken: string }) {
  const [refs, setRefs] = useState<EngineeringEvidenceView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<string>(ENGINEERING_EVIDENCE_KINDS[0]);
  const [identity, setIdentity] = useState('{}');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/internal/improvement-signals/evidence-refs?submissionId=${encodeURIComponent(submissionId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const body = await response.json().catch(() => null) as { ok?: boolean; refs?: EngineeringEvidenceView[]; error?: string } | null;
    if (!response.ok || !body?.ok) { setError(body?.error ?? `HTTP ${response.status}`); return; }
    setError(null);
    setRefs(body.refs ?? []);
  }, [accessToken, submissionId]);

  useEffect(() => { void load(); }, [load]);

  async function attach() {
    let parsed: unknown;
    try { parsed = JSON.parse(identity); } catch { setError('Identity must be a JSON object of hashes and ids.'); return; }
    setBusy(true);
    try {
      const response = await fetch('/api/internal/improvement-signals/evidence-refs', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, kind, identity: parsed }),
      });
      const body = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !body?.ok) { setError(body?.error ?? `HTTP ${response.status}`); return; }
      setIdentity('{}');
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-3 space-y-2 border-t border-[var(--ef-border-subtle)] pt-3" aria-label="Engineering evidence">
      <h4 className="text-xs font-semibold uppercase tracking-wide">Engineering evidence (not project truth)</h4>
      {error ? <p role="alert" className="text-xs text-red-400">{error}</p> : null}
      {refs ? <EngineeringEvidenceList refs={refs} /> : <p className="text-xs">Loading…</p>}
      <div className="flex flex-wrap items-start gap-2 text-xs">
        <select aria-label="Evidence kind" value={kind} onChange={(event) => setKind(event.target.value)}
          className="rounded border border-[var(--ef-border-subtle)] bg-transparent px-2 py-1">
          {ENGINEERING_EVIDENCE_KINDS.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
        <textarea aria-label="Evidence identity (JSON)" value={identity} rows={2} onChange={(event) => setIdentity(event.target.value)}
          className="min-w-[18rem] flex-1 rounded border border-[var(--ef-border-subtle)] bg-transparent px-2 py-1 font-mono" />
        <button type="button" disabled={busy} onClick={() => void attach()}
          className="rounded border border-[var(--ef-border-subtle)] px-2 py-1 font-semibold disabled:opacity-50">
          {busy ? 'Attaching…' : 'Attach reference'}
        </button>
      </div>
    </section>
  );
}
