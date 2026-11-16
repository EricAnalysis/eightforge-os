import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { attachLocatedOcrObservations } from '@/lib/extraction/ocrObservationSidecar';
import { pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import type { CustomerHeaderMappingContext } from '@/lib/customerAdaptation/headerMappingConsumption';

const MOCKED_MODULES = [
  '@/lib/server/supabaseAdmin',
  '@/lib/server/analysisJobService',
  '@/lib/server/documentExtraction',
  '@/lib/server/customerHeaderMappingLifecycle',
  '@/lib/server/documentAiEnrichment',
  '@/lib/server/aiDecisionPersistence',
  '@/lib/pipeline/decisionEngine',
  '@/lib/pipeline/workflowOrchestrator',
  '@/lib/server/ruleEngine',
  '@/lib/server/decisionEngine',
  '@/lib/server/workflowEngine',
  '@/lib/server/activity/logActivityEvent',
  '@/lib/server/intelligencePersistence',
  '@/lib/server/effectiveRecoveryConfirmations',
  '@/lib/pipeline/projectRerun',
  '@/lib/extraction/persistence/complianceShadow',
  '@/lib/extraction/persistence/sourceArtifactIdentity',
  '@/lib/server/blobExtractionPublication',
  '@/lib/server/spreadsheetGenerationProcessing',
] as const;

type SetupParams = {
  documentId?: string;
  documentType: string;
  projectId?: string | null;
  extractionMode?: string;
  canonicalResult?: Record<string, unknown>;
  canonicalError?: Error;
  heuristicDecisions?: Array<Record<string, unknown>>;
  storageVersions?: readonly [string | null, string | null];
  pendingStorageVersion?: boolean;
  pendingShadowPublisher?: boolean;
  customerHeaderMappings?: CustomerHeaderMappingContext | null;
  mappingLoadError?: Error;
  recoverySelections?: Readonly<{
    confirmedRateObservations: readonly Record<string, unknown>[];
    confirmedRecoveryCandidates: readonly Record<string, unknown>[];
  }>;
};

async function loadProcessDocument() {
  const importedProcessDocument = await import('@/lib/pipeline/processDocument');
  return importedProcessDocument.processDocument;
}

beforeAll(async () => {
  // Warm Vitest's transformed module graph outside the per-test timeout. Each test still
  // resets the module cache so its isolated doMock factories remain authoritative.
  await import('@/lib/pipeline/processDocument');
  vi.resetModules();
}, 120_000);

function buildCanonicalResult(overrides: Record<string, unknown> = {}) {
  return {
    handled: true,
    family: 'contract',
    intelligence: null,
    execution_trace_persisted: true,
    transaction_data_persisted: true,
    canonical_persistence_error: null,
    decisions_created: 0,
    decisions_updated: 0,
    decisions_deleted: 0,
    decisions_preserved: 0,
    tasks_created: 0,
    tasks_updated: 0,
    tasks_deleted: 0,
    tasks_preserved: 0,
    legacy_decisions_suppressed: 0,
    legacy_tasks_cancelled: 0,
    ...overrides,
  };
}

async function setupProcessDocumentTest(params: SetupParams) {
  const documentId = params.documentId ?? 'doc-1';
  const extractionPayload = {
    fields: {},
    extraction: {
      mode: params.extractionMode ?? 'ocr_recovery',
      text_preview: 'Recovered OCR contract text',
    },
  };
  attachLocatedOcrObservations(extractionPayload, {
    pages: [{
      page_number: 1,
      render_sha256: 'a'.repeat(64),
      width: 1224,
      height: 1584,
      text_detected: false,
      words: [],
    }],
  });
  const insertedExtraction = {
    id: 'ext-1',
    data: extractionPayload,
    created_at: '2026-03-29T12:00:00.000Z',
  };

  const documentSelectChain = {
    eq: vi.fn(),
    single: vi.fn(async () => ({
      data: {
        id: documentId,
        title: 'Test document',
        name: 'test-document.pdf',
        document_type: params.documentType,
        domain: 'public_works',
        status: 'uploaded',
        storage_path: `documents/${documentId}.pdf`,
        organization_id: 'org-1',
        project_id: params.projectId ?? 'project-123',
      },
      error: null,
    })),
  };
  documentSelectChain.eq.mockReturnValue(documentSelectChain);

  const publishNewBlobExtraction = vi.fn(async () => ({
    extraction: insertedExtraction,
    authorityVersion: 1,
    preferredExtractionId: insertedExtraction.id,
  }));
  const publishSpreadsheetGenerationFromProcessing = vi.fn(async () => null);

  // Authoritative mode: the mode-aware entry point delegates to A1 publication.
  const publishProcessedBlobExtraction = vi.fn(async (client: unknown, params: {
    documentId: string; organizationId: string; data: Record<string, unknown>; requestId: string;
    verifiedSource: Record<string, unknown> | null; unverifiedSource?: { safeMessage: string };
  }) => {
    if (!params.verifiedSource) {
      throw new Error(`Extraction source identity is unavailable: ${params.unverifiedSource?.safeMessage ?? ''}`);
    }
    return { mode: 'authoritative' as const, ...(await (publishNewBlobExtraction as unknown as (
      c: unknown, p: Record<string, unknown>) => Promise<Record<string, unknown>>)(client, {
      documentId: params.documentId, organizationId: params.organizationId, data: params.data,
      verifiedSource: params.verifiedSource, requestId: params.requestId,
    })) };
  });
  const replaceShadowLegacyFacts = vi.fn(async () => null);

  const admin = {
    from: vi.fn((table: string) => {
      if (table === 'documents') {
        return {
          select: vi.fn(() => documentSelectChain),
        };
      }

      throw new Error(`Unexpected table ${table}`);
    }),
    storage: {
      from: vi.fn(() => ({
        download: vi.fn(async () => ({
          data: {
            arrayBuffer: async () => new TextEncoder().encode('pdf-bytes').buffer,
            type: 'application/pdf',
          },
          error: null,
        })),
      })),
    },
  };

  const createAnalysisJob = vi.fn(async () => ({
    id: 'job-1',
  }));
  const updateJobStatus = vi.fn(async () => undefined);
  const setDocumentStatus = vi.fn(async (_input: { status: string }) => {
    void _input;
  });
  // Rest-typed so assertions can read positional arguments -- the recovery
  // context is argument 6, and an untyped mock makes that index unreachable.
  const extractDocument = vi.fn(async (..._args: readonly unknown[]) => extractionPayload);
  const loadActiveCustomerHeaderMappings = vi.fn(async () => {
    if (params.mappingLoadError) throw params.mappingLoadError;
    return params.customerHeaderMappings ?? null;
  });
  const recoverySelections = params.recoverySelections ?? {
    confirmedRateObservations: [],
    confirmedRecoveryCandidates: [],
  };
  const loadConfirmedRecoverySelections = vi.fn(async () => recoverySelections);
  const persistUploadedSourceArtifactIdentity = vi.fn(async () => ({
    status: 'persisted' as const,
    sourceArtifactId: 'source-artifact-1',
  }));
  const runAiEnrichment = vi.fn(async () => ({
    confidence_note: null,
  }));
  const persistAiEnrichmentDecisions = vi.fn(async () => undefined);
  const generateAndPersistDecisions = vi.fn(async () => params.heuristicDecisions ?? []);
  const orchestrateWorkflows = vi.fn(async () => undefined);
  const evaluateDocument = vi.fn(async () => ({
    matched: [],
    facts: {},
  }));
  const createDecisionsFromRules = vi.fn(async () => ({
    decisions: [],
    created: 0,
    updated: 0,
    skipped: 0,
  }));
  const createTasksFromDecisions = vi.fn(async () => ({
    created: 0,
    skipped: 0,
  }));
  const logActivityEvent = vi.fn(async () => undefined);
  const getProjectRerunStoredDocTypes = vi.fn(() => []);
  const storageVersions = params.storageVersions ?? [
    'object-1:version-1',
    'object-1:version-1',
  ];
  const captureStorageObjectVersion = params.pendingStorageVersion
    ? vi.fn(async () => null)
    : vi.fn()
        .mockResolvedValueOnce(storageVersions[0])
        .mockResolvedValue(storageVersions[1]);
  const publishExtractionComplianceShadowNonBlocking = params.pendingShadowPublisher
    ? vi.fn((input: Record<string, unknown>) => {
        void input;
        return new Promise<null>(() => undefined);
      })
    : vi.fn(async (input: Record<string, unknown>) => {
        void input;
        return null;
      });
  const scheduleExtractionComplianceShadow = vi.fn((input: {
    storageVersionBeforeDownload: string | null;
    storageBucket: string;
    storagePath: string;
  } & Record<string, unknown>) => {
    return (async () => {
      if (!input.storageVersionBeforeDownload) return;
      const after = await captureStorageObjectVersion(
        admin as never,
        input.storageBucket,
        input.storagePath,
      );
      await publishExtractionComplianceShadowNonBlocking({
        ...input,
        storageObjectVersion:
          input.storageVersionBeforeDownload === after
            ? input.storageVersionBeforeDownload
            : null,
      });
    })();
  });
  const generateAndPersistCanonicalIntelligence = params.canonicalError
    ? vi.fn(async () => {
        throw params.canonicalError;
      })
    : vi.fn(async () => buildCanonicalResult(params.canonicalResult));

  vi.doMock('@/lib/server/supabaseAdmin', () => ({
    getSupabaseAdmin: vi.fn(() => admin),
  }));
  vi.doMock('@/lib/server/analysisJobService', () => ({
    createAnalysisJob,
    updateJobStatus,
    setDocumentStatus,
  }));
  vi.doMock('@/lib/server/documentExtraction', () => ({
    extractDocument,
  }));
  vi.doMock('@/lib/server/customerHeaderMappingLifecycle', () => ({ loadActiveCustomerHeaderMappings }));
  vi.doMock('@/lib/server/documentAiEnrichment', () => ({
    runAiEnrichment,
  }));
  vi.doMock('@/lib/server/aiDecisionPersistence', () => ({
    persistAiEnrichmentDecisions,
  }));
  vi.doMock('@/lib/pipeline/decisionEngine', () => ({
    generateAndPersistDecisions,
  }));
  vi.doMock('@/lib/pipeline/workflowOrchestrator', () => ({
    orchestrateWorkflows,
  }));
  vi.doMock('@/lib/server/ruleEngine', () => ({
    evaluateDocument,
  }));
  vi.doMock('@/lib/server/decisionEngine', () => ({
    createDecisionsFromRules,
  }));
  vi.doMock('@/lib/server/workflowEngine', () => ({
    createTasksFromDecisions,
  }));
  vi.doMock('@/lib/server/activity/logActivityEvent', () => ({
    logActivityEvent,
  }));
  vi.doMock('@/lib/server/intelligencePersistence', () => ({
    generateAndPersistCanonicalIntelligence,
  }));
  vi.doMock('@/lib/server/effectiveRecoveryConfirmations', () => ({
    loadConfirmedRecoverySelections,
    hasConfirmedRecoverySelections: (selections: typeof recoverySelections | null) => Boolean(
      selections
      && (selections.confirmedRateObservations.length > 0
        || selections.confirmedRecoveryCandidates.length > 0),
    ),
  }));
  vi.doMock('@/lib/pipeline/projectRerun', () => ({
    getProjectRerunStoredDocTypes,
  }));
  vi.doMock('@/lib/extraction/persistence/complianceShadow', () => ({
    captureStorageObjectVersion,
    publishExtractionComplianceShadowNonBlocking,
    scheduleExtractionComplianceShadow,
  }));
  vi.doMock('@/lib/extraction/persistence/sourceArtifactIdentity', () => ({
    persistUploadedSourceArtifactIdentity,
  }));
  vi.doMock('@/lib/server/blobExtractionPublication', () => ({
    publishNewBlobExtraction, publishProcessedBlobExtraction, replaceShadowLegacyFacts }));
  vi.doMock('@/lib/server/spreadsheetGenerationProcessing', () => ({ publishSpreadsheetGenerationFromProcessing }));

  const processDocument = await loadProcessDocument();

  return {
    processDocument,
    spies: {
      createAnalysisJob,
      updateJobStatus,
      setDocumentStatus,
      extractDocument,
      loadActiveCustomerHeaderMappings,
      runAiEnrichment,
      persistAiEnrichmentDecisions,
      generateAndPersistCanonicalIntelligence,
      evaluateDocument,
      createDecisionsFromRules,
      createTasksFromDecisions,
      generateAndPersistDecisions,
      orchestrateWorkflows,
      logActivityEvent,
      getProjectRerunStoredDocTypes,
      captureStorageObjectVersion,
      publishExtractionComplianceShadowNonBlocking,
      scheduleExtractionComplianceShadow,
      loadConfirmedRecoverySelections,
      persistUploadedSourceArtifactIdentity,
      publishNewBlobExtraction,
      publishSpreadsheetGenerationFromProcessing,
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  for (const moduleId of MOCKED_MODULES) {
    vi.doUnmock(moduleId);
  }
});

describe('processDocument canonical persistence gating', () => {
  it('passes a newer nonpreferred extraction payload to both current-output writers', async () => {
    const a = { id: 'ext-a', created_at: '2026-11-08T12:00:00Z', data: {
      extraction: { text_preview: 'Usable contract evidence' }, fields: { typed_fields: { contract_ceiling: '100' } },
    } };
    const b = { id: 'ext-b', created_at: '2026-11-08T12:01:00Z', data: {
      extraction: { mode: 'pdf_fallback', text_preview: '' }, fields: { detected_document_type: 'contract' },
    } };
    expect(pickPreferredExtractionBlob([b, a])?.id).toBe(a.id);

    const { processDocument, spies } = await setupProcessDocumentTest({ documentType: 'contract' });
    spies.extractDocument.mockResolvedValueOnce(b.data);
    await expect(processDocument({ organizationId: 'org-1', documentId: 'doc-1',
      analysisMode: 'deterministic', triggeredBy: 'manual', admissionId: 'admission-1' })).resolves.toMatchObject({ success: true });
    expect(spies.publishNewBlobExtraction).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ documentId: 'doc-1', organizationId: 'org-1', data: b.data }));
    // Facts are no longer written from this payload: the A1 publication binds
    // them to its preferred blob (A here), not to the newer unusable B.
    expect(spies.generateAndPersistCanonicalIntelligence).toHaveBeenCalledWith(
      expect.objectContaining({ extractionData: b.data }),
    );
  });

  it('resolves one tenant/document-type mapping snapshot before extraction and passes the exact snapshot', async () => {
    const snapshot: CustomerHeaderMappingContext = Object.freeze({ organizationId: 'org-1', documentType: 'contract', revisions: Object.freeze([]) });
    const { processDocument, spies } = await setupProcessDocumentTest({ documentType: 'contract', customerHeaderMappings: snapshot });
    await expect(processDocument({ organizationId: 'org-1', documentId: 'doc-1', analysisMode: 'deterministic', triggeredBy: 'manual', admissionId: 'admission-1' }))
      .resolves.toMatchObject({ success: true });
    expect(spies.loadActiveCustomerHeaderMappings).toHaveBeenCalledOnce();
    expect(spies.loadActiveCustomerHeaderMappings).toHaveBeenCalledWith({ organizationId: 'org-1', documentType: 'contract' }, expect.any(Object));
    expect(spies.extractDocument.mock.calls[0]?.[6]).toBe(snapshot);
  });
  it('fails processing before extraction when the mapping snapshot cannot be proven', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({ documentType: 'contract', mappingLoadError: new Error('mapping_snapshot_unproven') });
    await expect(processDocument({ organizationId: 'org-1', documentId: 'doc-1', analysisMode: 'deterministic', triggeredBy: 'manual', admissionId: 'admission-1' }))
      .resolves.toMatchObject({ success: false, error: 'mapping_snapshot_unproven' });
    expect(spies.extractDocument).not.toHaveBeenCalled();
    expect(spies.scheduleExtractionComplianceShadow).not.toHaveBeenCalled();
    expect(spies.generateAndPersistCanonicalIntelligence).not.toHaveBeenCalled();
  });
  it('runs confirmed recovery reprocessing through extraction with zero provider-capable work', async () => {
    const registerBackgroundTask = vi.fn();
    const confirmedRateObservations = [{
      observation_id: 'obs:confirmed', confirmed_raw_text: '8.75',
    }];
    const confirmedRecoveryCandidates = [{ candidateId: 'candidate:confirmed' }];
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentType: 'contract',
      recoverySelections: { confirmedRateObservations, confirmedRecoveryCandidates },
    });

    await expect(processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'ai_enriched',
      triggeredBy: 'manual', admissionId: 'admission-1',
      processingPurpose: 'recovery_reprocess',
      registerBackgroundTask,
    })).resolves.toMatchObject({ success: true });

    expect(spies.loadConfirmedRecoverySelections).toHaveBeenCalledWith({
      organizationId: 'org-1',
      sourceDocumentId: 'doc-1',
      sourceArtifactId: 'source-artifact-1',
    });
    expect(spies.extractDocument.mock.calls[0]?.[5]).toEqual({
      confirmedRateObservations,
      confirmedRecoveryCandidates,
    });
    expect(spies.runAiEnrichment).not.toHaveBeenCalled();
    expect(spies.persistAiEnrichmentDecisions).not.toHaveBeenCalled();
    expect(spies.scheduleExtractionComplianceShadow).not.toHaveBeenCalled();
    expect(registerBackgroundTask).not.toHaveBeenCalled();
    expect(spies.generateAndPersistCanonicalIntelligence).toHaveBeenCalledWith(
      expect.objectContaining({ providerWorkAllowed: false }),
    );
  });

  it('fails an unbound recovery reprocess before extraction or provider-capable work', async () => {
    const registerBackgroundTask = vi.fn();
    const { processDocument, spies } = await setupProcessDocumentTest({ documentType: 'contract' });

    await expect(processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'ai_enriched',
      triggeredBy: 'manual', admissionId: 'admission-1',
      processingPurpose: 'recovery_reprocess',
      registerBackgroundTask,
    })).resolves.toMatchObject({
      success: false,
      error: 'No effective recovery confirmation was available',
    });

    expect(spies.extractDocument).not.toHaveBeenCalled();
    expect(spies.runAiEnrichment).not.toHaveBeenCalled();
    expect(spies.scheduleExtractionComplianceShadow).not.toHaveBeenCalled();
    expect(spies.generateAndPersistCanonicalIntelligence).not.toHaveBeenCalled();
    expect(registerBackgroundTask).not.toHaveBeenCalled();
  });

  it('keeps normal AI enrichment and provider-capable scheduling unchanged without confirmations', async () => {
    const registerBackgroundTask = vi.fn();
    const { processDocument, spies } = await setupProcessDocumentTest({ documentType: 'contract' });

    await expect(processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'ai_enriched',
      triggeredBy: 'manual', admissionId: 'admission-1',
      registerBackgroundTask,
    })).resolves.toMatchObject({ success: true });

    expect(spies.runAiEnrichment).toHaveBeenCalledOnce();
    expect(spies.persistAiEnrichmentDecisions).toHaveBeenCalledOnce();
    expect(spies.scheduleExtractionComplianceShadow).toHaveBeenCalledOnce();
    expect(registerBackgroundTask).toHaveBeenCalledWith(expect.any(Promise));
    expect(spies.generateAndPersistCanonicalIntelligence).toHaveBeenCalledWith(
      expect.objectContaining({ providerWorkAllowed: true }),
    );
  });

  it('keeps provider work on an ordinary reprocess of a document that has confirmations', async () => {
    // Provider capability is decided by the request's purpose, never by whether
    // a confirmation exists. Proposals are generated from the spines still
    // withheld, so if one confirmed recovery disabled provider work for the
    // document, Forgewing could never propose for the page's remaining
    // abstentions again -- confirm one of thirteen and lose the other twelve.
    const registerBackgroundTask = vi.fn();
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentType: 'contract',
      recoverySelections: {
        confirmedRateObservations: [{ observation_id: 'obs:confirmed', confirmed_raw_text: '8.75' }],
        confirmedRecoveryCandidates: [{ candidateId: 'candidate:confirmed' }],
      },
    });

    await expect(processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'ai_enriched',
      triggeredBy: 'manual', admissionId: 'admission-1',
      registerBackgroundTask,
    })).resolves.toMatchObject({ success: true });

    // The confirmations are still applied -- they just do not gate the provider.
    expect(spies.extractDocument.mock.calls[0]?.[5]).toMatchObject({
      confirmedRateObservations: [{ observation_id: 'obs:confirmed' }],
    });
    expect(spies.runAiEnrichment).toHaveBeenCalledOnce();
    expect(spies.scheduleExtractionComplianceShadow).toHaveBeenCalledOnce();
    expect(spies.generateAndPersistCanonicalIntelligence).toHaveBeenCalledWith(
      expect.objectContaining({ providerWorkAllowed: true }),
    );
  });

  it('captures one storage generation and completes the non-fatal compliance write', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentType: 'contract',
    });
    const result = await processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    });
    expect(result.success).toBe(true);
    await vi.waitFor(() => {
      expect(spies.scheduleExtractionComplianceShadow).toHaveBeenCalledWith(
        expect.objectContaining({
          locatedObservations: expect.objectContaining({
            pages: [expect.objectContaining({ page_number: 1 })],
          }),
        }),
      );
      expect(spies.captureStorageObjectVersion).toHaveBeenCalledTimes(3);
      expect(spies.publishExtractionComplianceShadowNonBlocking).toHaveBeenCalledWith(
        expect.objectContaining({ storageObjectVersion: 'object-1:version-1' }),
      );
    });
  });

  it('refuses to bind downloaded bytes to a changed storage generation', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentType: 'contract',
      storageVersions: ['object-1:version-1', 'object-1:version-2'],
    });
    const result = await processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    });
    expect(result.success).toBe(true);
    await vi.waitFor(() => {
      expect(spies.publishExtractionComplianceShadowNonBlocking).toHaveBeenCalledWith(
        expect.objectContaining({ storageObjectVersion: null }),
      );
    });
  });

  it('continues when bounded storage identity capture yields no identity', async () => {
    const pendingStorage = await setupProcessDocumentTest({
      documentType: 'contract',
      pendingStorageVersion: true,
    });
    await expect(pendingStorage.processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    })).resolves.toMatchObject({ success: true });
    expect(pendingStorage.spies.scheduleExtractionComplianceShadow).toHaveBeenCalledOnce();
  });

  it('does not wait for pending Step 1 shadow publication', async () => {
    const registerBackgroundTask = vi.fn();
    const pendingPublisher = await setupProcessDocumentTest({
      documentType: 'contract',
      pendingShadowPublisher: true,
    });
    await expect(pendingPublisher.processDocument({
      organizationId: 'org-1',
      documentId: 'doc-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
      registerBackgroundTask,
    })).resolves.toMatchObject({ success: true });
    expect(pendingPublisher.spies.scheduleExtractionComplianceShadow).toHaveBeenCalledOnce();
    expect(registerBackgroundTask).toHaveBeenCalledWith(expect.any(Promise));
  });

  it('keeps Williamson-style contract failures at extracted and blocks all downstream decisioning', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentId: 'williamson-doc',
      documentType: 'williamson_contract',
      extractionMode: 'ocr_recovery',
      canonicalError: new Error('Williamson canonical write failed'),
    });

    const result = await processDocument({
      documentId: 'williamson-doc',
      organizationId: 'org-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    });

    expect(result).toMatchObject({
      success: false,
      jobId: 'job-1',
      processing_status: 'extracted',
      error: 'Williamson canonical write failed',
    });
    expect(spies.setDocumentStatus.mock.calls.map(([call]) => call.status)).toEqual([
      'processing',
      'extracted',
      'extracted',
    ]);
    expect(spies.setDocumentStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'decisioned' }),
    );
    expect(spies.setDocumentStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed' }),
    );
    expect(spies.updateJobStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-1',
        status: 'failed',
        errorMessage: 'Williamson canonical write failed',
        resultExtractionId: 'ext-1',
      }),
    );
    expect(spies.evaluateDocument).not.toHaveBeenCalled();
    expect(spies.createDecisionsFromRules).not.toHaveBeenCalled();
    expect(spies.createTasksFromDecisions).not.toHaveBeenCalled();
    expect(spies.generateAndPersistDecisions).not.toHaveBeenCalled();
    expect(spies.orchestrateWorkflows).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      '[processDocument] canonical intelligence persistence failed',
      expect.objectContaining({
        documentId: 'williamson-doc',
        organizationId: 'org-1',
        projectId: 'project-123',
        documentType: 'williamson_contract',
        extractionMode: 'ocr_recovery',
        error: 'Williamson canonical write failed',
      }),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      '[processDocument] blocking decisioned status after canonical persistence failure',
      expect.objectContaining({
        documentId: 'williamson-doc',
        projectId: 'project-123',
        documentType: 'williamson_contract',
        executionTracePersisted: false,
      }),
    );
  });

  it('blocks invoice decisioning when canonical work returns without persisting the execution trace', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentId: 'invoice-doc',
      documentType: 'invoice',
      extractionMode: 'pdf_text',
      canonicalResult: {
        family: 'invoice',
        execution_trace_persisted: false,
      },
    });

    const result = await processDocument({
      documentId: 'invoice-doc',
      organizationId: 'org-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    });

    expect(result).toMatchObject({
      success: false,
      jobId: 'job-1',
      processing_status: 'extracted',
      error: 'Canonical intelligence trace did not persist for invoice invoice-doc.',
    });
    expect(spies.updateJobStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-1',
        status: 'failed',
        resultExtractionId: 'ext-1',
      }),
    );
    expect(spies.evaluateDocument).not.toHaveBeenCalled();
    expect(spies.generateAndPersistDecisions).not.toHaveBeenCalled();
    expect(spies.orchestrateWorkflows).not.toHaveBeenCalled();
  });

  it('offers the same byte-derived spreadsheet job to the default-off publisher after legacy persistence', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentId: 'spreadsheet-doc', documentType: 'transaction_data', extractionMode: 'spreadsheet',
      canonicalResult: { family: 'spreadsheet' },
    });
    const result = await processDocument({ documentId: 'spreadsheet-doc',
      organizationId: 'org-1', analysisMode: 'deterministic', triggeredBy: 'manual', admissionId: 'admission-1' });
    expect(result).toMatchObject({ success: true });
    expect(spies.publishSpreadsheetGenerationFromProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1', documentId: 'spreadsheet-doc', projectId: 'project-123',
        sourceBytes: expect.any(ArrayBuffer), processingAttemptId: 'job-1',
        storageVersionBeforeDownload: 'object-1:version-1',
        storageVersionAfterDownload: 'object-1:version-1',
      }),
    );
    expect(spies.generateAndPersistCanonicalIntelligence.mock.invocationCallOrder[0])
      .toBeLessThan(spies.publishSpreadsheetGenerationFromProcessing.mock.invocationCallOrder[0]);
  });

  it('fails the job before extracted or canonical work when normalized facts do not bind', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({ documentType: 'contract' });
    spies.publishNewBlobExtraction.mockRejectedValueOnce(Object.assign(new Error(
      'Extraction ext-1 published at authority version 3, but its normalized facts were not bound: '
      + 'Normalized fact source authority changed: stale normalized fact source authority'),
    { name: 'NormalizationBindingFailure', code: '55000' }));
    const result = await processDocument({ organizationId: 'org-1', documentId: 'doc-1',
      analysisMode: 'deterministic', triggeredBy: 'manual', admissionId: 'admission-1' });
    expect(result).toMatchObject({ success: false, error: 'Failed to persist extraction', jobId: 'job-1' });
    expect(spies.setDocumentStatus.mock.calls.map(([call]) => call.status)).not.toContain('extracted');
    expect(spies.updateJobStatus).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-1',
      status: 'failed', errorMessage: expect.stringContaining('normalized facts were not bound') }));
    expect(spies.generateAndPersistCanonicalIntelligence).not.toHaveBeenCalled();
    expect(spies.evaluateDocument).not.toHaveBeenCalled();
    expect(spies.orchestrateWorkflows).not.toHaveBeenCalled();
  });

  it('keeps legacy document and job statuses identical whatever the A2-S2 publication outcome', async () => {
    const outcomes = [
      ['gate off', async () => null],
      ['generation completed', async () => ({ generationId: 'generation-1', rowCount: 3 })],
      ['stale source refused', async () => {
        throw Object.assign(new Error('selected spreadsheet source changed'), { code: '55000' });
      }],
    ] as const;
    const observed: Array<{ label: string; observation: unknown }> = [];
    for (const [label, publish] of outcomes) {
      vi.restoreAllMocks();
      vi.resetModules();
      for (const moduleId of MOCKED_MODULES) vi.doUnmock(moduleId);
      const { processDocument, spies } = await setupProcessDocumentTest({
        documentId: 'spreadsheet-doc', documentType: 'transaction_data', extractionMode: 'spreadsheet',
        canonicalResult: { family: 'spreadsheet' },
      });
      spies.publishSpreadsheetGenerationFromProcessing.mockImplementationOnce(publish as never);
      const result = await processDocument({ documentId: 'spreadsheet-doc',
        organizationId: 'org-1', analysisMode: 'deterministic', triggeredBy: 'manual', admissionId: 'admission-1' });
      expect(spies.publishSpreadsheetGenerationFromProcessing).toHaveBeenCalledTimes(1);
      observed.push({ label, observation: {
        result,
        documentStatuses: spies.setDocumentStatus.mock.calls.map(([call]) => call.status),
        jobStatuses: spies.updateJobStatus.mock.calls.map((args) =>
          ((args as unknown[])[0] as { status?: string } | undefined)?.status),
      } });
    }
    // A completed generation is evidence only: it never upgrades a status, and a
    // refused one never downgrades the legacy-served outcome.
    expect(observed[0].observation).toMatchObject({ result: { success: true } });
    expect(observed[1].observation).toEqual(observed[0].observation);
    expect(observed[2].observation).toEqual(observed[0].observation);
  });

  it('fails spreadsheet transaction_data reprocesses when canonical persistence returns a trace failure', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentId: 'spreadsheet-doc',
      documentType: 'transaction_data',
      extractionMode: 'spreadsheet',
      canonicalResult: {
        family: 'spreadsheet',
        execution_trace_persisted: false,
        transaction_data_persisted: true,
        canonical_persistence_error: 'Execution trace persistence failed for spreadsheet-doc: documents.intelligence_trace update timed out',
      },
    });

    const result = await processDocument({
      documentId: 'spreadsheet-doc',
      organizationId: 'org-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    });

    expect(result).toMatchObject({
      success: false,
      jobId: 'job-1',
      processing_status: 'failed',
      error: 'Execution trace persistence failed for spreadsheet-doc: documents.intelligence_trace update timed out',
    });
    expect(spies.updateJobStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-1',
        status: 'failed',
        completedAt: expect.any(String),
        errorMessage: 'Execution trace persistence failed for spreadsheet-doc: documents.intelligence_trace update timed out',
        resultExtractionId: null,
      }),
    );
    expect(spies.setDocumentStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: 'spreadsheet-doc',
        status: 'failed',
        processingError: 'Execution trace persistence failed for spreadsheet-doc: documents.intelligence_trace update timed out',
        processedAt: expect.any(String),
      }),
    );
    expect(spies.setDocumentStatus).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: 'decisioned' }),
    );
    expect(spies.generateAndPersistDecisions).not.toHaveBeenCalled();
    expect(spies.orchestrateWorkflows).not.toHaveBeenCalled();
  });

  it('preserves the old decisioned path for non-contract primary documents', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentId: 'notice-doc',
      documentType: 'notice',
      extractionMode: 'pdf_text',
      canonicalResult: {
        handled: false,
        family: 'notice',
        execution_trace_persisted: false,
      },
      heuristicDecisions: [{ id: 'heuristic-1' }],
    });

    const result = await processDocument({
      documentId: 'notice-doc',
      organizationId: 'org-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    });

    expect(result).toMatchObject({
      success: true,
      jobId: 'job-1',
      processing_status: 'decisioned',
    });
    expect(spies.generateAndPersistDecisions).toHaveBeenCalledTimes(1);
    expect(spies.orchestrateWorkflows).toHaveBeenCalledTimes(1);
    expect(spies.setDocumentStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'decisioned' }),
    );
    expect(spies.updateJobStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-1',
        status: 'completed',
        resultExtractionId: 'ext-1',
      }),
    );
  });

  it('logs canonical document processing as document/project activity, not decision activity', async () => {
    const { processDocument, spies } = await setupProcessDocumentTest({
      documentId: 'canonical-doc',
      documentType: 'invoice',
      projectId: 'project-123',
      extractionMode: 'pdf_text',
      canonicalResult: {
        handled: true,
        family: 'invoice',
        execution_trace_persisted: true,
      },
    });

    await processDocument({
      documentId: 'canonical-doc',
      organizationId: 'org-1',
      analysisMode: 'deterministic',
      triggeredBy: 'manual', admissionId: 'admission-1',
    });

    expect(spies.logActivityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        organization_id: 'org-1',
        project_id: 'project-123',
        entity_type: 'document',
        entity_id: 'canonical-doc',
        event_type: 'updated',
        new_value: expect.objectContaining({
          action: 'pipeline_processing_canonical_intelligence',
          document_id: 'canonical-doc',
          project_id: 'project-123',
          validation_refresh_requested: true,
        }),
      }),
    );
    expect(spies.logActivityEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'decision',
        entity_id: 'canonical-doc',
      }),
    );
  });
});
