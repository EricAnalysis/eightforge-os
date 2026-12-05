'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ExternalLink, FileText, GitBranch, Layers } from 'lucide-react';
import { EvidencePeekDrawer } from '@/components/ui/EvidencePeekDrawer';
import { inferGoverningDocumentFamily } from '@/lib/documentPrecedence';
import type { CanonicalProjectDocumentRelationshipInput } from '@/lib/projectFacts';
import type { ProjectDocumentRow, ProjectOverviewModel } from '@/lib/projectOverview';

type ConnectedAuthorityLineageProps = {
  projectId: string;
  documents: readonly ProjectDocumentRow[];
  documentRelationships: readonly CanonicalProjectDocumentRelationshipInput[];
  model: ProjectOverviewModel;
};

type LineageNode = {
  document: ProjectDocumentRow;
  familyLabel: string;
  order: number;
  statusLabel: string;
  tone: 'success' | 'warning' | 'danger' | 'info' | 'muted';
  incomingEdges: Array<{ label: string; fromTitle: string }>;
  outgoingEdges: Array<{ label: string; toTitle: string }>;
};

function docTitle(doc: Pick<ProjectDocumentRow, 'title' | 'name'>): string {
  return doc.title?.trim() || doc.name;
}

function formatRelationshipLabel(relType: string | null | undefined): string {
  switch ((relType ?? '').trim().toLowerCase()) {
    case 'amends':
    case 'modifies':
      return 'Amends';
    case 'supersedes':
    case 'replaces':
      return 'Supersedes';
    case 'supplements':
    case 'adds_requirements':
      return 'Supplements';
    case 'attached_to':
      return 'Attached To';
    default:
      return relType ? relType.replace(/[_-]+/g, ' ') : 'Linked';
  }
}

function familyRankAndLabel(doc: ProjectDocumentRow): { order: number; label: string } {
  const family = inferGoverningDocumentFamily({
    document_role: doc.document_role ?? null,
    document_type: doc.document_type,
    title: doc.title,
    name: doc.name,
  });

  switch (family) {
    case 'contract': {
      const lower = `${doc.document_type ?? ''} ${doc.title ?? ''} ${doc.name}`.toLowerCase();
      if (lower.includes('amend') || lower.includes('change order') || lower.includes('modif')) {
        return { order: 1, label: 'Amendment' };
      }
      return { order: 0, label: 'Contract' };
    }
    case 'rate_sheet':
      return { order: 2, label: 'Rate / Sheet' };
    case 'invoice':
      return { order: 3, label: 'Invoice' };
    case 'permit':
    case 'ticket_support':
      return { order: 4, label: 'Support' };
    default: {
      const t = (doc.document_type ?? '').toLowerCase();
      if (t.includes('transaction') || t.includes('spreadsheet')) {
        return { order: 2, label: 'Transaction Data' };
      }
      if (t.includes('invoice')) return { order: 3, label: 'Invoice' };
      if (t.includes('contract')) return { order: 0, label: 'Contract' };
      return { order: 5, label: 'Document' };
    }
  }
}

function nodeToneClasses(tone: LineageNode['tone']): {
  card: string;
  dot: string;
  pill: string;
} {
  switch (tone) {
    case 'danger':
      return {
        card: 'border-[var(--ef-critical-a30)] hover:border-[var(--ef-critical)]',
        dot: 'bg-[var(--ef-critical)]',
        pill: 'border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]',
      };
    case 'warning':
      return {
        card: 'border-[var(--ef-warning-a30)] hover:border-[var(--ef-warning)]',
        dot: 'bg-[var(--ef-warning)]',
        pill: 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]',
      };
    case 'success':
      return {
        card: 'border-[var(--ef-success-a30)] hover:border-[var(--ef-success)]',
        dot: 'bg-[var(--ef-success)]',
        pill: 'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]',
      };
    case 'info':
      return {
        card: 'border-[var(--ef-rel-border)] hover:border-[var(--ef-rel-accent)]',
        dot: 'bg-[var(--ef-rel-accent)]',
        pill: 'border-[var(--ef-rel-border)] bg-[var(--ef-rel-bg)] text-[var(--ef-rel-accent)]',
      };
    default:
      return {
        card: 'border-[var(--ef-border-subtle-a80)] hover:border-[var(--ef-purple-border)]',
        dot: 'bg-[var(--ef-text-muted)]',
        pill: 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)]',
      };
  }
}

/**
 * Connected Authority Lineage
 * Renders strictly authoritative project documents and persisted document_relationships.
 * Never fabricates relationships that are not present in EightForge's database.
 */
export function ConnectedAuthorityLineage({
  projectId,
  documents,
  documentRelationships,
  model,
}: ConnectedAuthorityLineageProps) {
  const [peekDocumentId, setPeekDocumentId] = useState<string | null>(null);

  const docById = useMemo(
    () => new Map(documents.map((d) => [d.id, d])),
    [documents],
  );

  const nodes = useMemo<LineageNode[]>(() => {
    const incomingByDoc = new Map<string, Array<{ label: string; fromTitle: string }>>();
    const outgoingByDoc = new Map<string, Array<{ label: string; toTitle: string }>>();

    for (const rel of documentRelationships) {
      const sourceId = rel.source_document_id;
      const targetId = rel.target_document_id;
      if (!sourceId || !targetId) continue;
      const sourceDoc = docById.get(sourceId);
      const targetDoc = docById.get(targetId);
      const label = formatRelationshipLabel(rel.relationship_type);
      if (sourceDoc && targetDoc) {
        const out = outgoingByDoc.get(sourceId) ?? [];
        out.push({ label, toTitle: docTitle(targetDoc) });
        outgoingByDoc.set(sourceId, out);

        const inc = incomingByDoc.get(targetId) ?? [];
        inc.push({ label, fromTitle: docTitle(sourceDoc) });
        incomingByDoc.set(targetId, inc);
      }
    }

    return documents
      .map((doc) => {
        const { order, label: familyLabel } = familyRankAndLabel(doc);
        const statusInfo = model.document_status_by_id?.[doc.id];
        let tone: LineageNode['tone'] = 'muted';
        let statusLabel = doc.processing_status || 'Uploaded';

        if (doc.processing_status === 'failed' || statusInfo?.tone === 'danger') {
          tone = 'danger';
          statusLabel = statusInfo?.label || 'Blocked';
        } else if (statusInfo?.tone === 'warning') {
          tone = 'warning';
          statusLabel = statusInfo.label;
        } else if (statusInfo?.tone === 'success') {
          tone = 'success';
          statusLabel = statusInfo.label;
        } else if (doc.authority_status === 'active') {
          tone = 'success';
          statusLabel = 'Active Authority';
        } else if (doc.authority_status === 'superseded' || doc.authority_status === 'archived') {
          tone = 'muted';
          statusLabel = doc.authority_status === 'superseded' ? 'Superseded' : 'Archived';
        } else if (doc.processing_status === 'extracted' || doc.processing_status === 'decisioned') {
          tone = 'info';
          statusLabel = 'Processed';
        }

        return {
          document: doc,
          familyLabel,
          order,
          statusLabel,
          tone,
          incomingEdges: incomingByDoc.get(doc.id) ?? [],
          outgoingEdges: outgoingByDoc.get(doc.id) ?? [],
        };
      })
      .sort((a, b) => a.order - b.order || docTitle(a.document).localeCompare(docTitle(b.document)));
  }, [documents, documentRelationships, docById, model.document_status_by_id]);

  const peekNode = useMemo(
    () => (peekDocumentId ? nodes.find((n) => n.document.id === peekDocumentId) ?? null : null),
    [nodes, peekDocumentId],
  );

  if (documents.length === 0) return null;

  const verifiedRelationshipCount = documentRelationships.filter(
    (rel) => rel.source_document_id && rel.target_document_id,
  ).length;

  return (
    <section className="ef-intel-lineage p-4 sm:p-5">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <GitBranch className="h-4 w-4 text-[var(--ef-rel-accent)]" />
          <h2 className="ef-display text-[14.5px] font-semibold text-[var(--ef-text-primary)]">
            Connected Authority &amp; Document Lineage
          </h2>
          <span className="inline-flex items-center rounded-full border border-[var(--ef-rel-border)] bg-[var(--ef-rel-bg)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--ef-rel-accent)]">
            {documents.length} {documents.length === 1 ? 'Source' : 'Sources'}
          </span>
          <span className="inline-flex items-center rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--ef-text-secondary)]">
            {verifiedRelationshipCount}{' '}
            {verifiedRelationshipCount === 1 ? 'Recorded Link' : 'Recorded Links'}
          </span>
        </div>

        <a
          href="#project-documents"
          className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--ef-purple-accent)] transition hover:underline"
        >
          <span>Manage precedence</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </a>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {nodes.slice(0, 10).map((node) => {
          const styles = nodeToneClasses(node.tone);
          const primaryEdge = node.outgoingEdges[0] ?? null;

          return (
            <button
              key={node.document.id}
              type="button"
              onClick={() => setPeekDocumentId(node.document.id)}
              className={`group flex flex-col justify-between rounded-xl border bg-[var(--ef-surface-elevated)] p-3 text-left shadow-[var(--ef-rim-light)] transition hover:bg-[var(--ef-surface-hover)] ${styles.card}`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--ef-text-muted)]">
                    {node.familyLabel}
                  </span>
                  <span className={`h-2 w-2 shrink-0 rounded-full ${styles.dot}`} />
                </div>
                <p className="mt-1.5 line-clamp-2 text-[13px] font-semibold leading-snug text-[var(--ef-text-primary)] group-hover:text-[var(--ef-purple-accent)]">
                  {docTitle(node.document)}
                </p>
              </div>

              <div className="mt-2.5 space-y-1.5">
                {primaryEdge ? (
                  <p className="truncate text-[11px] font-medium text-[var(--ef-rel-accent)]">
                    {primaryEdge.label} → {primaryEdge.toTitle}
                  </p>
                ) : (
                  <p className="truncate text-[11px] text-[var(--ef-text-muted)]">
                    {node.incomingEdges.length > 0
                      ? `${node.incomingEdges.length} incoming link${node.incomingEdges.length === 1 ? '' : 's'}`
                      : 'No explicit link recorded'}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${styles.pill}`}>
                    {node.statusLabel}
                  </span>
                  <span className="text-[11px] font-medium text-[var(--ef-text-muted)] group-hover:text-[var(--ef-text-primary)]">
                    Peek
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {nodes.length > 10 ? (
        <p className="mt-2.5 text-[12px] text-[var(--ef-text-muted)]">
          Showing 10 of {nodes.length} project documents.{' '}
          <a href="#project-documents" className="font-medium text-[var(--ef-purple-accent)] hover:underline">
            View all in Documents tab →
          </a>
        </p>
      ) : null}

      <EvidencePeekDrawer
        open={Boolean(peekNode)}
        onClose={() => setPeekDocumentId(null)}
        title={peekNode ? docTitle(peekNode.document) : 'Source Evidence'}
        subtitle={
          peekNode
            ? `${peekNode.familyLabel} · ${peekNode.document.document_type || 'Document'}`
            : undefined
        }
        badgeLabel={peekNode?.statusLabel}
        sourceHref={peekNode ? `/platform/documents/${peekNode.document.id}` : null}
        sourceLinkLabel="Open Document Intel"
      >
        {peekNode ? (
          <div className="space-y-4">
            <div className="ef-precision-card p-4">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--ef-text-muted)]">
                <FileText className="h-3.5 w-3.5 text-[var(--ef-purple-primary)]" />
                <span>Authoritative Document Metadata</span>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-[12.5px]">
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">File Name</dt>
                  <dd className="mt-0.5 break-all font-medium text-[var(--ef-text-primary)]">
                    {peekNode.document.name}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">Authority Status</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekNode.document.authority_status || 'Standard'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">Processing State</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekNode.document.processing_status}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">Precedence Rank</dt>
                  <dd className="ef-tabular mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekNode.document.operator_override_precedence ??
                      peekNode.document.precedence_rank ??
                      'Unranked'}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="ef-precision-card p-4">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--ef-text-muted)]">
                <Layers className="h-3.5 w-3.5 text-[var(--ef-rel-accent)]" />
                <span>Recorded Relationships</span>
              </div>

              {peekNode.outgoingEdges.length === 0 && peekNode.incomingEdges.length === 0 ? (
                <p className="mt-2.5 text-[12.5px] text-[var(--ef-text-muted)]">
                  No explicit document relationships are recorded for this source yet. Open the Documents tab to review or link governing relationships.
                </p>
              ) : (
                <ul className="mt-2.5 space-y-2 text-[12.5px]">
                  {peekNode.outgoingEdges.map((edge, idx) => (
                    <li
                      key={`out-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-3 py-2"
                    >
                      <span className="font-semibold text-[var(--ef-rel-accent)]">{edge.label}</span>
                      <span className="truncate text-[var(--ef-text-primary)]">{edge.toTitle}</span>
                    </li>
                  ))}
                  {peekNode.incomingEdges.map((edge, idx) => (
                    <li
                      key={`in-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-3 py-2"
                    >
                      <span className="truncate text-[var(--ef-text-primary)]">{edge.fromTitle}</span>
                      <span className="shrink-0 font-semibold text-[var(--ef-text-muted)]">
                        {edge.label} this
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <Link
                href={`/platform/documents/${peekNode.document.id}`}
                onClick={() => setPeekDocumentId(null)}
                className="ef-btn-primary inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-[12.5px]"
              >
                <span>Inspect Anchors &amp; Extracted Facts</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
              <Link
                href={`/platform/projects/${projectId}/resolve`}
                onClick={() => setPeekDocumentId(null)}
                className="inline-flex items-center justify-center rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-primary)] transition hover:bg-[var(--ef-surface-hover)]"
              >
                Resolution Queue
              </Link>
            </div>
          </div>
        ) : null}
      </EvidencePeekDrawer>
    </section>
  );
}
