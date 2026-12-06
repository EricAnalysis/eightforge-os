'use client';

import { useMemo, useState } from 'react';
import type {
  DocumentAnchorCaptureMode,
  DocumentFactAnchorRecord,
} from '@/lib/documentFactAnchors';
import type { DocumentFactReviewStatus } from '@/lib/documentFactReviews';
import type { DocumentFactOverrideActionType } from '@/lib/documentFactOverrides';
import {
  RATE_SCHEDULE_KIND_FIELD_KEY,
  type DocumentIntelligenceViewModel,
} from '@/lib/documentIntelligenceViewModel';
import { FactEvidencePanel } from '@/components/document-intelligence/FactEvidencePanel';
import {
  ContractPricingAssemblySection,
  FactLedger,
} from '@/components/document-intelligence/FactLedger';
import { DocumentSourceViewer } from '@/components/document-intelligence/DocumentSourceViewer';
import { ResizableSplitPane } from '@/components/ui/ResizableSplitPane';

const RATE_SCHEDULE_FIELD_KEYS = new Set([
  'rate_schedule_present',
  'rate_schedule_pages',
  RATE_SCHEDULE_KIND_FIELD_KEY,
]);

function normalizeFieldKey(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;

  const normalized = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  return normalized || null;
}

function resolveRequestedFactId(params: {
  model: DocumentIntelligenceViewModel;
  factId?: string | null;
  fieldKey?: string | null;
}): string | null {
  if (params.factId && params.model.factById.has(params.factId)) {
    return params.factId;
  }

  const normalizedFieldKey = normalizeFieldKey(params.fieldKey);
  if (!normalizedFieldKey) {
    return params.model.defaultFactId;
  }

  return (
    params.model.facts.find(
      (fact) => normalizeFieldKey(fact.fieldKey) === normalizedFieldKey,
    )?.id ?? params.model.defaultFactId
  );
}

function findAnchorIdForPage(
  fact: DocumentIntelligenceViewModel['facts'][number] | null,
  page: number | null,
): string | null {
  if (!fact || page == null) return null;

  const matchingAnchor = fact.anchors.find((anchor) => {
    const startPage = anchor.startPage ?? anchor.pageNumber;
    const endPage = anchor.endPage ?? anchor.pageNumber;
    if (startPage == null || endPage == null) return false;
    return page >= startPage && page <= endPage;
  });

  return matchingAnchor?.id ?? null;
}

export function DocumentIntelligenceWorkspace({
  model,
  signedUrl,
  fileExt,
  filename,
  onSaveFactOverride,
  onSaveFactReview,
  onSaveFactAnchor,
  onSaveRateScheduleAnchor,
  initialSelectedFactId,
  initialSelectedFieldKey,
  initialPage,
  navigationKey,
  variant = 'default',
}: {
  model: DocumentIntelligenceViewModel;
  signedUrl: string | null;
  fileExt: string;
  filename: string;
  onSaveFactOverride: (input: {
    fieldKey: string;
    valueJson: unknown;
    rawValue?: string | null;
    actionType: DocumentFactOverrideActionType;
    reason?: string | null;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  onSaveFactReview: (input: {
    fieldKey: string;
    reviewStatus: DocumentFactReviewStatus;
    reviewedValueJson?: unknown;
    notes?: string | null;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  onSaveFactAnchor: (input: {
    fieldKey: string;
    overrideId?: string | null;
    anchorType: 'text' | 'region';
    pageNumber: number;
    snippet?: string | null;
    quoteText?: string | null;
    rectJson?: Record<string, unknown> | null;
    anchorJson?: Record<string, unknown> | null;
  }) => Promise<
    | { ok: true; anchor: DocumentFactAnchorRecord }
    | { ok: false; error: string }
  >;
  onSaveRateScheduleAnchor: (input: {
    startPage: number;
    endPage: number;
    rectJson?: Record<string, unknown> | null;
  }) => Promise<
    | { ok: true; anchor: DocumentFactAnchorRecord }
    | { ok: false; error: string }
  >;
  initialSelectedFactId?: string | null;
  initialSelectedFieldKey?: string | null;
  initialPage?: number | null;
  navigationKey?: string | null;
  variant?: 'default' | 'workspace';
}) {
  const requestedFactId = useMemo(
    () =>
      resolveRequestedFactId({
        model,
        factId: initialSelectedFactId,
        fieldKey: initialSelectedFieldKey,
      }),
    [initialSelectedFactId, initialSelectedFieldKey, model],
  );

  const requestedAnchorId = useMemo(() => {
    const requestedFact = requestedFactId ? model.factById.get(requestedFactId) ?? null : null;
    return findAnchorIdForPage(requestedFact, initialPage ?? null);
  }, [initialPage, model.factById, requestedFactId]);

  const [selectedFactId, setSelectedFactId] = useState<string | null>(requestedFactId);
  const [manualAnchorId, setManualAnchorId] = useState<string | null>(requestedAnchorId);
  const [captureMode, setCaptureMode] = useState<DocumentAnchorCaptureMode | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const isWorkspace = variant === 'workspace';

  const resolvedSelectedFactId = useMemo(() => {
    if (selectedFactId && model.factById.has(selectedFactId)) return selectedFactId;
    return model.defaultFactId;
  }, [model.defaultFactId, model.factById, selectedFactId]);

  const selectedFact = useMemo(
    () => (resolvedSelectedFactId ? model.factById.get(resolvedSelectedFactId) ?? null : null),
    [model.factById, resolvedSelectedFactId],
  );

  const activeAnchorId = useMemo(() => {
    if (manualAnchorId && selectedFact?.anchors.some((anchor) => anchor.id === manualAnchorId)) {
      return manualAnchorId;
    }
    return selectedFact?.anchors[0]?.id ?? null;
  }, [manualAnchorId, selectedFact]);

  const activeAnchor = useMemo(
    () => selectedFact?.anchors.find((anchor) => anchor.id === activeAnchorId) ?? selectedFact?.anchors[0] ?? null,
    [activeAnchorId, selectedFact],
  );

  const canMarkRateSchedule = useMemo(
    () =>
      fileExt === 'pdf' &&
      Boolean(signedUrl) &&
      model.family === 'contract' &&
      Boolean(selectedFact?.fieldKey) &&
      RATE_SCHEDULE_FIELD_KEYS.has(selectedFact?.fieldKey ?? ''),
    [fileExt, model.family, selectedFact?.fieldKey, signedUrl],
  );

  const handleSelectAnchor = (anchorId: string) => {
    setManualAnchorId(anchorId);
    setFocusToken((value) => value + 1);
  };

  const handleCreateAnchor = async (input: {
    fieldKey: string;
    overrideId?: string | null;
    anchorType: 'text' | 'region';
    pageNumber: number;
    snippet?: string | null;
    quoteText?: string | null;
    rectJson?: Record<string, unknown> | null;
    anchorJson?: Record<string, unknown> | null;
  }) => {
    const result = await onSaveFactAnchor(input);
    if (result.ok) {
      setManualAnchorId(`manual:${result.anchor.id}`);
      setCaptureMode(null);
      setFocusToken((value) => value + 1);
    }
    return result;
  };

  const handleCreateRateScheduleAnchor = async (input: {
    startPage: number;
    endPage: number;
    rectJson?: Record<string, unknown> | null;
  }) => {
    const result = await onSaveRateScheduleAnchor(input);
    if (result.ok) {
      setManualAnchorId(`manual:${result.anchor.id}`);
      setCaptureMode(null);
      setFocusToken((value) => value + 1);
    }
    return result;
  };

  const handleSelectFact = (factId: string) => {
    setSelectedFactId(factId);
    setManualAnchorId(null);
    setCaptureMode(null);
    setFocusToken((value) => value + 1);
  };

  if (isWorkspace) {
    return (
      <section className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--ef-background-primary)]">
        <div className="grid min-h-0 min-w-0 flex-1 gap-0 lg:grid-cols-[minmax(16rem,28%)_minmax(0,47%)_minmax(15rem,25%)]">
          <aside className="min-h-0 border-r border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)]">
            <FactLedger
              groups={model.groups}
              documentFamily={model.family}
              selectedFactId={resolvedSelectedFactId}
              onSelectFact={handleSelectFact}
              variant="workspace"
              belowFiltersSlot={
                model.shouldSurfaceContractPricingAssembly
                  ? <ContractPricingAssemblySection rows={model.contractPricingAssemblyRows ?? []} />
                  : null
              }
            />
          </aside>

          <div className="min-h-0 min-w-0 border-r border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)]">
            <DocumentSourceViewer
              signedUrl={signedUrl}
              fileExt={fileExt}
              filename={filename}
              sourceTextPages={model.sourceTextPages}
              fact={selectedFact}
              anchors={selectedFact?.anchors ?? []}
              activeAnchor={activeAnchor}
              pageMarkerCounts={model.pageMarkerCounts}
              focusToken={focusToken}
              captureMode={captureMode}
              initialPage={initialPage ?? null}
              navigationKey={navigationKey ?? null}
              rateScheduleAnchor={model.rateScheduleAnchor}
              rateSchedulePages={model.rateSchedulePages}
              onCancelCapture={() => setCaptureMode(null)}
              onCreateAnchor={handleCreateAnchor}
              onCreateRateScheduleAnchor={handleCreateRateScheduleAnchor}
              variant="workspace"
            />
          </div>

          <aside className="min-h-0 bg-[var(--ef-background-secondary)]">
            <FactEvidencePanel
              key={selectedFact?.id ?? 'no-fact-selected'}
              fact={selectedFact}
              activeAnchorId={activeAnchorId}
              onSelectAnchor={handleSelectAnchor}
              onSaveFactOverride={onSaveFactOverride}
              onSaveFactReview={onSaveFactReview}
              captureMode={captureMode}
              canAttachAnchors={fileExt === 'pdf' && Boolean(signedUrl)}
              canMarkRateSchedule={canMarkRateSchedule}
              onStartAnchorCapture={setCaptureMode}
              onCancelAnchorCapture={() => setCaptureMode(null)}
              variant="workspace"
            />
          </aside>
        </div>
      </section>
    );
  }

  return (
    <section className="ef-precision-card overflow-hidden">
      <div className="border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
              Analytical Workbench · Fact &amp; Evidence Verification
            </p>
            <h3 className="ef-display mt-1 text-[17px] font-semibold text-[var(--ef-text-primary)]">
              Structured facts with inspectable source provenance
            </h3>
            <p className="mt-1 text-[12.5px] text-[var(--ef-text-muted)]">
              Drag the center divider to resize the ledger against the anchored source viewer.
            </p>
          </div>
          <div className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-4 py-2.5 text-right shadow-[var(--ef-rim-light)]">
            <p className="text-[11px] font-semibold text-[var(--ef-text-muted)]">Coverage</p>
            <p className="ef-tabular mt-0.5 text-[13.5px] font-semibold text-[var(--ef-text-primary)]">
              {model.counts.totalFacts} facts · {model.groups.length} groups
            </p>
            {model.rateSchedulePages ? (
              <p className="mt-0.5 text-[11.5px] text-[var(--ef-text-muted)]">
                Rate schedule: {model.rateSchedulePages}
                {model.rateScheduleSource === 'human' ? ' · human' : ''}
              </p>
            ) : null}
          </div>
        </div>
      </div>

      <ResizableSplitPane
        storageKey="ef-doc-intel-split"
        initialLeftPercent={44}
        minLeftPercent={30}
        maxLeftPercent={64}
        left={(
          <div className="flex min-h-0 min-w-0 flex-col bg-[var(--ef-background-secondary)]">
            <FactLedger
              groups={model.groups}
              documentFamily={model.family}
              selectedFactId={resolvedSelectedFactId}
              onSelectFact={handleSelectFact}
            />
            <div className="shrink-0 border-t border-[var(--ef-border-subtle-a80)]">
              <FactEvidencePanel
                key={selectedFact?.id ?? 'no-fact-selected'}
                fact={selectedFact}
                activeAnchorId={activeAnchorId}
                onSelectAnchor={handleSelectAnchor}
                onSaveFactOverride={onSaveFactOverride}
                onSaveFactReview={onSaveFactReview}
                captureMode={captureMode}
                canAttachAnchors={fileExt === 'pdf' && Boolean(signedUrl)}
                canMarkRateSchedule={canMarkRateSchedule}
                onStartAnchorCapture={setCaptureMode}
                onCancelAnchorCapture={() => setCaptureMode(null)}
              />
            </div>
          </div>
        )}
        right={(
          <div className="min-w-0 bg-[var(--ef-background-inset)]">
            <DocumentSourceViewer
              signedUrl={signedUrl}
              fileExt={fileExt}
              filename={filename}
              sourceTextPages={model.sourceTextPages}
              fact={selectedFact}
              anchors={selectedFact?.anchors ?? []}
              activeAnchor={activeAnchor}
              pageMarkerCounts={model.pageMarkerCounts}
              focusToken={focusToken}
              captureMode={captureMode}
              initialPage={initialPage ?? null}
              navigationKey={navigationKey ?? null}
              rateScheduleAnchor={model.rateScheduleAnchor}
              rateSchedulePages={model.rateSchedulePages}
              onCancelCapture={() => setCaptureMode(null)}
              onCreateAnchor={handleCreateAnchor}
              onCreateRateScheduleAnchor={handleCreateRateScheduleAnchor}
            />
          </div>
        )}
      />
    </section>
  );
}
