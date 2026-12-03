import { describe, expect, it, vi } from 'vitest';

import { loadCurrentDocumentFactOverrides } from '@/lib/documentFactOverrideHistoryClient';

describe('document correction display refresh', () => {
  const latest = [
    { id: 'other-users-replacement', fieldKey: 'nte_amount', isActive: true },
    { id: 'just-saved', fieldKey: 'nte_amount', isActive: false },
    { id: 'old-alias', fieldKey: 'contract_ceiling', isActive: false },
  ];

  it('uses the current server history, including a later concurrent replacement', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ factOverrides: latest }), { status: 200 }));

    const result = await loadCurrentDocumentFactOverrides({
      documentId: 'document-1',
      organizationId: 'org-1',
      accessToken: 'token',
      fetcher,
    });

    expect(result).toEqual(latest);
    expect(result.filter((row) => row.isActive).map((row) => row.id)).toEqual(['other-users-replacement']);
    expect(fetcher).toHaveBeenCalledWith('/api/documents/document-1?orgId=org-1', {
      headers: { Authorization: 'Bearer token' },
      cache: 'no-store',
    });
  });

  it('refuses an incomplete history instead of presenting a saved row as current', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));

    await expect(loadCurrentDocumentFactOverrides({
      documentId: 'document-1',
      organizationId: null,
      accessToken: 'token',
      fetcher,
    })).rejects.toThrow('Current correction history was unavailable');
  });
});
