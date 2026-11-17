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

/**
 * Gate 3 P-C: the governed project authority for project truth. Returns null
 * outside guarded serving (legacy behaviour, unchanged) and while loading.
 * A failed read is reported as unavailable authority, never as legacy truth.
 */
export function useGovernedProjectAuthority(projectId: string | null): CanonicalProjectGovernedAuthorityInput | null {
  const [authority, setAuthority] = useState<CanonicalProjectGovernedAuthorityInput | null>(null);
  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    void (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = {};
      if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
      const response = await fetch(`/api/projects/${projectId}/governed-facts`, { headers });
      if (!response.ok) return UNAVAILABLE;
      const body = await response.json() as { mode?: string } & Partial<CanonicalProjectGovernedAuthorityInput>;
      if (body.mode === 'legacy') return null;
      return body.mode === 'governed' && body.rateAuthority && body.completeness
        ? { rateAuthority: body.rateAuthority, completeness: body.completeness }
        : UNAVAILABLE;
    })().catch(() => UNAVAILABLE).then((next) => {
      if (!cancelled) setAuthority(next);
    });
    return () => { cancelled = true; };
  }, [projectId]);
  return authority;
}
