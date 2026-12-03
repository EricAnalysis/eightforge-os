import type { DocumentFactOverrideRecord } from '@/lib/documentFactOverrides';

/** Re-read the document's committed correction history after a write. */
export async function loadCurrentDocumentFactOverrides(params: {
  documentId: string;
  organizationId: string | null;
  accessToken: string;
  fetcher?: typeof fetch;
}): Promise<DocumentFactOverrideRecord[]> {
  const query = params.organizationId ? `?orgId=${encodeURIComponent(params.organizationId)}` : '';
  const response = await (params.fetcher ?? fetch)(`/api/documents/${params.documentId}${query}`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Current correction history was unavailable');

  const body = await response.json().catch(() => null) as { factOverrides?: unknown } | null;
  if (!Array.isArray(body?.factOverrides)) {
    throw new Error('Current correction history was unavailable');
  }
  return body.factOverrides as DocumentFactOverrideRecord[];
}
