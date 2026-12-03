import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { EngineeringEvidenceList, evidenceIdentityLines, type EngineeringEvidenceView } from '@/components/platform/EngineeringEvidencePanel';

const artifact = { status: 'unavailable' as const, reason: 'artifact_bytes_not_stored',
  action: 'EightForge stores only this reference, not the artifact. Verify it offline.' };
const verified: EngineeringEvidenceView = {
  refId: 'r1', verification: 'verified', kind: 'run_artifact', refDigestSha256: 'a'.repeat(64),
  attachedBy: '11111111-1111-4111-8111-111111111111', attachedAt: '2026-12-03T20:00:00Z',
  ref: { identity: { sha256: 'b'.repeat(64), runId: 'run-4', fileName: 'inv-02.json', byteLength: 12 } }, artifact,
};

describe('EngineeringEvidenceList (Phase B)', () => {
  it('shows identity, verification and the artifact-unavailable action, and labels it engineering evidence', () => {
    const html = renderToStaticMarkup(<EngineeringEvidenceList refs={[verified]} />);
    expect(html).toContain('run artifact');
    expect(html).toContain('Reference verifies');
    expect(html).toContain('runId: run-4');
    expect(html).toContain('Artifact not stored in EightForge.');
    expect(html).not.toMatch(/<a /);
  });

  it('warns loudly for a reference that no longer verifies and shows no identity for it', () => {
    const html = renderToStaticMarkup(<EngineeringEvidenceList refs={[{ ...verified, verification: 'digest_mismatch', ref: null }]} />);
    expect(html).toContain('do not rely on it');
    expect(evidenceIdentityLines({ ...verified, ref: null })).toEqual([]);
  });

  it('says plainly when nothing is attached', () => {
    expect(renderToStaticMarkup(<EngineeringEvidenceList refs={[]} />)).toContain('No engineering evidence attached.');
  });
});
