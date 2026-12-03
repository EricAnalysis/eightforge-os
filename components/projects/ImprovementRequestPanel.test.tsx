import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '@/lib/extraction/domain/hash';
import {
  NovelImprovementPreview,
  PLATFORM_DISCLOSURE_NOTICE,
  disclosureDigest,
  novelImprovementBody,
} from '@/components/projects/ImprovementRequestPanel';

const preview = { statement: 'Invoice 2026-007 rate reads one dollar high; contact Pat at 555-0100.', kind: 'defect' as const,
  idempotencyKey: '11111111-1111-4111-8111-111111111111' };

describe('customer-approved improvement proposal (G-5)', () => {
  it('states the required recipient notice verbatim', () => {
    expect(PLATFORM_DISCLOSURE_NOTICE).toBe('Authorized EightForge platform staff will be able to read the approved improvement proposal. Your original statement remains within your organization.');
  });

  it('renders the statement as organization-only, an editable proposal, the notice, and an unchecked approval', () => {
    const html = renderToStaticMarkup(<NovelImprovementPreview preview={preview} busy={false} onConfirm={() => {}} onEdit={() => {}} />);
    expect(html).toContain('Your statement (stays within your organization)');
    expect(html).toContain('Shareable improvement proposal');
    expect(html).toContain('<textarea');
    expect(html).toContain('Authorized EightForge platform staff will be able to read the approved improvement proposal.');
    expect(html).toContain('It is not shared with any AI provider by this approval.');
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*>/u);
    // Default action shares nothing until the box is ticked.
    expect(html).toContain('Confirm report without sharing');
    expect(html).toContain('It cannot be routed to engineering.');
  });

  it('sends no proposal unless one was approved, and then only the approved text, its digest and the explicit flag', async () => {
    expect(novelImprovementBody(preview)).toEqual({ statement: preview.statement, requestKind: 'defect',
      idempotencyKey: preview.idempotencyKey, confirmed: true });
    const approvedText = 'Invoice rate reads one dollar high.';
    const digest = await disclosureDigest(approvedText);
    expect(digest).toBe(sha256Hex(approvedText));
    expect(novelImprovementBody(preview, { approvedText, approvedTextDigestSha256: digest })).toEqual({
      statement: preview.statement, requestKind: 'defect', idempotencyKey: preview.idempotencyKey, confirmed: true,
      disclosure: { approvedText, approvedTextDigestSha256: digest, approvedForPlatformStaff: true } });
  });

  it('digests the exact displayed text, so any edit changes what is approved', async () => {
    expect(await disclosureDigest('Quote “Contractor”')).not.toBe(await disclosureDigest('Quote "Contractor"'));
    expect(await disclosureDigest('x ')).not.toBe(await disclosureDigest('x'));
  });
});

describe('novelSubmissionSharingNotice', () => {
  it('never tells an operator a repeated report shared nothing when the first one may have', async () => {
    const { novelSubmissionSharingNotice } = await import('./ImprovementRequestPanel');
    expect(novelSubmissionSharingNotice({ alreadySubmitted: true, proposalShared: false })).toMatch(/already on file/);
    expect(novelSubmissionSharingNotice({ alreadySubmitted: true, proposalShared: false })).not.toMatch(/No proposal was shared/);
    expect(novelSubmissionSharingNotice({ alreadySubmitted: false, proposalShared: false })).toMatch(/No proposal was shared/);
    expect(novelSubmissionSharingNotice({ alreadySubmitted: false, proposalShared: true })).toMatch(/Approved proposal shared/);
    expect(novelSubmissionSharingNotice({ alreadySubmitted: true, proposalShared: true })).toMatch(/Approved proposal shared/);
  });
});
