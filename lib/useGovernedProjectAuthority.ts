'use client';

import { useEffect, useState } from 'react';
import type { CanonicalProjectGovernedAuthorityInput } from '@/lib/projectFacts';
import { supabase } from '@/lib/supabaseClient';

const UNAVAILABLE: CanonicalProjectGovernedAuthorityInput = {
  rateAuthority: { state: 'nonserving', governingRows: 0, verifiedScopedRows: 0, reviewRequiredRows: 0, incompleteDocumentIds: [] },
  completeness: {
    state: 'nonserving',
    reasons: ['governed_read_failed'],
    counts: { documents: 0, contributing: 0, complete: 0, partial: 0, unproven: 0, nonserving: 0, duplicates: 0,
      verifiedFacts: 0, withheldFacts: 0 },
  },
};

// V1 authority remediation (A-02): while the governed read is in flight the
// project truth serves nothing (no legacy values), until the server says which
// mode applies.
const PENDING: CanonicalProjectGovernedAuthorityInput = {
  ...UNAVAILABLE,
  completeness: { ...UNAVAILABLE.completeness, reasons: ['governed_read_pending'] },
};

/**
 * Gate 3 P-C: the governed project authority for project truth. Returns null
 * only when the server reports legacy serving (legacy behaviour, unchanged).
 * While a read is pending it is the PENDING authority, which serves nothing;
 * a failed read is unavailable authority, never legacy truth. `revision`
 * changes when documents are republished, revoked or re-ranked, and forces a
 * fresh read (A-02).
 */
export function useGovernedProjectAuthority(
  projectId: string | null,
  revision = '',
): CanonicalProjectGovernedAuthorityInput | null {
  const [authority, setAuthority] = useState<CanonicalProjectGovernedAuthorityInput | null>(PENDING);
  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    setAuthority(PENDING);
    void (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = {};
      if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
      const response = await fetch(`/api/projects/${projectId}/governed-facts`, { headers });
      if (!response.ok) return UNAVAILABLE;
      const body = await response.json() as { mode?: string; facts?: { status?: string; documents?: unknown } }
        & Partial<CanonicalProjectGovernedAuthorityInput>;
      if (body.mode === 'legacy') return null;
      if (body.mode !== 'governed' || !body.rateAuthority || !body.completeness) return UNAVAILABLE;
      // Gate 3 D1: governed D1 values (contract dates) need the served facts
      // and authorized corrections; an unread project leaves them unavailable.
      const read = body.facts?.status === 'read' && Array.isArray(body.facts.documents);
      return {
        rateAuthority: body.rateAuthority,
        completeness: body.completeness,
        ...(read ? {
          documents: body.facts!.documents as NonNullable<CanonicalProjectGovernedAuthorityInput['documents']>,
          corrections: Array.isArray(body.corrections) ? body.corrections : [],
        } : {}),
      };
    })().catch(() => UNAVAILABLE).then((next) => {
      if (!cancelled) setAuthority(next);
    });
    return () => { cancelled = true; };
  }, [projectId, revision]);
  return authority;
}
