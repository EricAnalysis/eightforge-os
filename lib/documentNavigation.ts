type SearchParamsLike = {
  get(name: string): string | null;
};

export type DocumentLinkContext =
  | { source: 'project'; projectId: string }
  | { source: 'documents' };

export type DocumentDetailContextMode = 'project' | 'documents' | 'direct';

export type ResolvedDocumentDetailContext = {
  mode: DocumentDetailContextMode;
  linkedProjectId: string | null;
};

function normalizeValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function buildDocumentDetailHref(
  documentId: string,
  context?: DocumentLinkContext,
): string {
  const baseHref = `/platform/documents/${documentId}`;
  if (!context) return baseHref;

  const params = new URLSearchParams();
  params.set('source', context.source);

  if (context.source === 'project') {
    params.set('projectId', context.projectId);
  }

  const query = params.toString();
  return query ? `${baseHref}?${query}` : baseHref;
}

export function buildDocumentsDocumentHref(documentId: string): string {
  return buildDocumentDetailHref(documentId, { source: 'documents' });
}

export function buildProjectDocumentHref(documentId: string, projectId: string): string {
  return buildDocumentDetailHref(documentId, { source: 'project', projectId });
}

/**
 * C-2 (2026-12-01): open a document on one field with its correction editor
 * open (action=manual_override is the existing document-page action). The
 * document page focuses the fact only when the field matches one of its facts.
 */
export function buildDocumentFieldCorrectionHref(documentId: string, fieldKey: string, projectId?: string | null): string {
  const baseHref = projectId ? buildProjectDocumentHref(documentId, projectId) : buildDocumentDetailHref(documentId);
  const [pathname, existingQuery = ''] = baseHref.split('?');
  const params = new URLSearchParams(existingQuery);
  params.set('fieldKey', fieldKey);
  params.set('action', 'manual_override');
  return `${pathname}?${params.toString()}`;
}

export function buildContractPricingRowsHref(documentId: string, projectId: string): string {
  const baseHref = buildProjectDocumentHref(documentId, projectId);
  const [pathname, existingQuery = ''] = baseHref.split('?');
  const params = new URLSearchParams(existingQuery);
  params.set('tab', 'extraction');
  params.set('section', 'rate-table');
  return `${pathname}?${params.toString()}#rate-table`;
}

export function buildProjectDocumentsForgeHref(
  projectId: string,
  documentId?: string | null,
): string {
  const params = new URLSearchParams();
  if (documentId) {
    params.set('documentId', documentId);
  }

  const query = params.toString();
  return `/platform/projects/${projectId}${query ? `?${query}` : ''}#project-documents`;
}

export function resolveDocumentDetailContext(
  searchParams: SearchParamsLike,
  linkedProjectId?: string | null,
): ResolvedDocumentDetailContext {
  const source = searchParams.get('source');
  const requestedProjectId = normalizeValue(searchParams.get('projectId'));
  const normalizedLinkedProjectId = normalizeValue(linkedProjectId);

  if (
    source === 'project' &&
    normalizedLinkedProjectId &&
    requestedProjectId === normalizedLinkedProjectId
  ) {
    return {
      mode: 'project',
      linkedProjectId: normalizedLinkedProjectId,
    };
  }

  if (source === 'documents') {
    return {
      mode: 'documents',
      linkedProjectId: normalizedLinkedProjectId,
    };
  }

  return {
    mode: 'direct',
    linkedProjectId: normalizedLinkedProjectId,
  };
}
