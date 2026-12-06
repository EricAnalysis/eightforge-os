'use client';

import { useEffect, useRef, useState } from 'react';
import { FileUp, Loader2, Upload, X } from 'lucide-react';
import { UPLOAD_DOCUMENT_TYPES } from '@/lib/documentTypes';
import { supabase } from '@/lib/supabaseClient';

const DOCUMENT_TYPE_LABELS: Record<(typeof UPLOAD_DOCUMENT_TYPES)[number], string> = {
  contract: 'Contract / Amendment',
  price_sheet: 'Rate Schedule / Price Sheet',
  invoice: 'Invoice / Pay App',
  report: 'Report / Summary',
  policy: 'Policy / Authority',
  procedure: 'Procedure / SOP',
  specification: 'Specification / Exhibit',
  transaction_data: 'Transaction / Ticket Export',
  other: 'Supporting Document',
};

export type ValidatorDocumentUploadModalProps = {
  open: boolean;
  projectId: string;
  defaultDocumentType?: string | null;
  contextHint?: string | null;
  onClose: () => void;
  onUploaded: (document: { id: string; title: string; processed: boolean }) => void | Promise<void>;
};

function resolveInitialDocumentType(value?: string | null): (typeof UPLOAD_DOCUMENT_TYPES)[number] {
  if (value && (UPLOAD_DOCUMENT_TYPES as readonly string[]).includes(value)) {
    return value as (typeof UPLOAD_DOCUMENT_TYPES)[number];
  }
  return 'contract';
}

export function suggestUploadDocumentTypeForFinding(ruleId?: string | null, subjectType?: string | null): (typeof UPLOAD_DOCUMENT_TYPES)[number] {
  const token = `${ruleId ?? ''} ${subjectType ?? ''}`.toLowerCase();
  if (token.includes('rate') || token.includes('schedule') || token.includes('price')) return 'price_sheet';
  if (token.includes('invoice')) return 'invoice';
  if (token.includes('ticket') || token.includes('transaction') || token.includes('work')) return 'transaction_data';
  if (token.includes('contract') || token.includes('amendment')) return 'contract';
  return 'other';
}

/**
 * Project-scoped inline document upload dialog for Validator operators.
 * Reuses existing POST /api/documents/upload and POST /api/documents/process
 * without forcing the operator to leave the Validator investigation context.
 */
export function ValidatorDocumentUploadModal({
  open,
  projectId,
  defaultDocumentType,
  contextHint,
  onClose,
  onUploaded,
}: ValidatorDocumentUploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [documentType, setDocumentType] = useState<(typeof UPLOAD_DOCUMENT_TYPES)[number]>(
    resolveInitialDocumentType(defaultDocumentType),
  );
  const [autoProcess, setAutoProcess] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [phaseLabel, setPhaseLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setTitle('');
    setDocumentType(resolveInitialDocumentType(defaultDocumentType));
    setAutoProcess(true);
    setSubmitting(false);
    setPhaseLabel(null);
    setError(null);
  }, [open, defaultDocumentType]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !submitting) {
        event.stopPropagation();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  function handleFileSelected(selected: File | null) {
    setFile(selected);
    setError(null);
    if (selected && !title.trim()) {
      const stripped = selected.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      setTitle(stripped || selected.name);
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!file) {
      setError('Select a file to upload.');
      return;
    }
    if (!title.trim()) {
      setError('Enter a clear document title.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setPhaseLabel('Uploading document to project...');

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setError('Not signed in. Please refresh and sign in again.');
        return;
      }

      const form = new FormData();
      form.append('title', title.trim());
      form.append('documentType', documentType);
      form.append('projectId', projectId);
      form.append('file', file);

      const uploadRes = await fetch('/api/documents/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const uploadBody = await uploadRes.json().catch(() => null) as {
        ok?: boolean;
        document?: { id: string; title: string };
        error?: { message?: string } | string;
      } | null;

      if (!uploadRes.ok || !uploadBody?.ok || !uploadBody.document?.id) {
        const message =
          typeof uploadBody?.error === 'string'
            ? uploadBody.error
            : uploadBody?.error?.message ?? 'Upload failed. Verify the file and try again.';
        setError(message);
        return;
      }

      const uploadedId = uploadBody.document.id;
      const uploadedTitle = uploadBody.document.title || title.trim();
      let processed = false;

      if (autoProcess) {
        setPhaseLabel('Starting extraction pipeline...');
        const processRes = await fetch('/api/documents/process', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ documentId: uploadedId }),
        });
        processed = processRes.ok;
      }

      await onUploaded({ id: uploadedId, title: uploadedTitle, processed });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Document upload failed.');
    } finally {
      setSubmitting(false);
      setPhaseLabel(null);
    }
  }

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-[var(--ef-backdrop)] backdrop-blur-[3px]"
        onClick={() => {
          if (!submitting) onClose();
        }}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Upload Project Source Document"
        className="relative z-10 w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] shadow-[0_28px_72px_var(--ef-shadow-overlay)]"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-5 py-4">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-[var(--ef-purple-accent)]">
              Validator · Source Document Upload
            </p>
            <h2 className="ef-display mt-0.5 text-[16px] font-bold text-[var(--ef-text-primary)]">
              Attach missing source document
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close upload dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-secondary)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)] disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {contextHint ? (
            <div className="rounded-xl border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
              {contextHint}
            </div>
          ) : null}

          <div>
            <label className="block text-[11px] font-semibold text-[var(--ef-text-secondary)]">
              Source file (PDF, Excel, CSV, Word, or EML)
            </label>
            <input
              ref={fileInputRef}
              type="file"
              onChange={(event) => handleFileSelected(event.target.files?.[0] ?? null)}
              accept=".pdf,.xlsx,.xls,.csv,.docx,.doc,.eml,.txt,.png,.jpg,.jpeg"
              className="sr-only"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={submitting}
              className="mt-1.5 flex w-full items-center justify-between gap-3 rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-4 py-3 text-left transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <FileUp className="h-4 w-4 shrink-0 text-[var(--ef-purple-accent)]" />
                <span className="truncate text-[13px] font-medium text-[var(--ef-text-primary)]">
                  {file ? file.name : 'Choose a file from your computer...'}
                </span>
              </div>
              <span className="shrink-0 text-[11px] font-semibold text-[var(--ef-purple-accent)]">
                {file ? `${Math.max(1, Math.round(file.size / 1024))} KB` : 'Browse'}
              </span>
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="validator-upload-title"
                className="block text-[11px] font-semibold text-[var(--ef-text-secondary)]"
              >
                Document title
              </label>
              <input
                id="validator-upload-title"
                type="text"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                disabled={submitting}
                placeholder="e.g., Amendment 02 Rate Schedule"
                className="mt-1.5 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-primary)] px-3 py-2 text-[13px] text-[var(--ef-text-primary)] outline-none focus:border-[var(--ef-purple-primary)]"
              />
            </div>

            <div>
              <label
                htmlFor="validator-upload-type"
                className="block text-[11px] font-semibold text-[var(--ef-text-secondary)]"
              >
                Document type
              </label>
              <select
                id="validator-upload-type"
                value={documentType}
                onChange={(event) =>
                  setDocumentType(event.target.value as (typeof UPLOAD_DOCUMENT_TYPES)[number])
                }
                disabled={submitting}
                className="mt-1.5 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-primary)] px-3 py-2 text-[13px] text-[var(--ef-text-primary)] outline-none focus:border-[var(--ef-purple-primary)]"
              >
                {UPLOAD_DOCUMENT_TYPES.map((typeKey) => (
                  <option key={typeKey} value={typeKey}>
                    {DOCUMENT_TYPE_LABELS[typeKey]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-start gap-2.5 rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-3.5 py-2.5 text-[12px] text-[var(--ef-text-secondary)]">
            <input
              type="checkbox"
              checked={autoProcess}
              onChange={(event) => setAutoProcess(event.target.checked)}
              disabled={submitting}
              className="mt-0.5 rounded border-[var(--ef-border-strong)] accent-[var(--ef-purple-primary)]"
            />
            <span>
              Run extraction immediately after upload so new facts and evidence enter the project before revalidation.
            </span>
          </label>

          {error ? (
            <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--ef-critical)]">
              {error}
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3 border-t border-[var(--ef-border-subtle-a80)] pt-3.5">
            <span className="text-[11.5px] text-[var(--ef-text-muted)]">
              {phaseLabel ?? 'Scoped directly to this project.'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12px] font-semibold text-[var(--ef-text-secondary)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !file || !title.trim()}
                className="ef-btn-primary inline-flex items-center gap-1.5 rounded-lg border border-transparent px-4 py-2 text-[12px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                <span>{submitting ? 'Uploading...' : 'Upload to Project'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
