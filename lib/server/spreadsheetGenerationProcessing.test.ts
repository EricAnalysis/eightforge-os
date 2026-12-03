import { afterEach, describe, expect, it, vi } from 'vitest';
import { utils, write } from 'xlsx';

import { sha256Hex } from '@/lib/extraction/domain/hash';
import { parseWorkbook } from '@/lib/extraction/xlsx/parseWorkbook';
import { detectSheets } from '@/lib/extraction/xlsx/detectSheets';
import { normalizeTransactionData } from '@/lib/extraction/xlsx/normalizeTransactionData';
import {
  publishSpreadsheetGenerationFromProcessing,
  resolveSpreadsheetProcessingSource,
} from '@/lib/server/spreadsheetGenerationProcessing';
import { publishTransactionGenerationForDocument } from '@/lib/server/transactionDataPersistence';

vi.mock('@/lib/server/transactionDataPersistence', () => ({
  publishTransactionGenerationForDocument: vi.fn(async () => ({ generationId: 'generation-1', rowCount: 1 })),
}));

const sourceBytes = new TextEncoder().encode('one actual downloaded workbook').buffer;
const sourceSha256 = sha256Hex(sourceBytes);
const normalized = { source_type: 'transaction_data', row_count: 1, records: [{
  id: 'sheet:2', evidence_ref: 'sheet:2', source_sheet_name: 'Sheet',
  source_row_number: 2, raw_row: { A: 'one' },
}], summary: {} };
const payload = { extraction: { mode: 'spreadsheet', content_layers_v1: {
  spreadsheet: { workbook: { row_limit_reached: false }, normalized_transaction_data: normalized },
} } };

function input(
  overrides: Record<string, unknown> = {},
  selectedArtifactId = 'artifact-1',
  fixtureBytes: ArrayBuffer = sourceBytes,
) {
  const fixtureSha256 = sha256Hex(fixtureBytes);
  const artifact = {
    id: 'artifact-1', organization_id: 'org-1', source_document_id: 'doc-1',
    source_sha256: fixtureSha256, storage_object_version: 'version-1',
    storage_bucket: 'documents', storage_path: 'org-1/doc-1.xlsx', byte_length: fixtureBytes.byteLength,
  };
  const authority = { selected_source_artifact_id: selectedArtifactId, authority_version: '2' };
  const admin = { from(table: string) {
    const row = table === 'extraction_source_artifacts' ? artifact
      : table === 'spreadsheet_source_authority' ? authority : null;
    if (!row) throw new Error(`unexpected table ${table}`);
    const chain = { select: () => chain, eq: () => chain,
      single: async () => ({ data: row, error: null }) };
    return chain;
  } };
  return { admin: admin as never, organizationId: 'org-1', projectId: 'project-1',
    documentId: 'doc-1', storageBucket: 'documents', storagePath: 'org-1/doc-1.xlsx',
    storageVersionBeforeDownload: 'version-1', storageVersionAfterDownload: 'version-1',
    sourceBytes: fixtureBytes, processingIdentity: { status: 'persisted' as const,
      sourceArtifactId: 'artifact-1', sourceSha256: fixtureSha256, storageObjectVersion: 'version-1',
      outcome: 'newly_populated' as const, failure: null },
    processingAttemptId: 'job-1', extractionPayload: payload, ...overrides };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('A2-S2 processing source binding', () => {
  it('does no source or publication work while the gate is off', async () => {
    const result = await publishSpreadsheetGenerationFromProcessing(input({ admin: {
      from() { throw new Error('source queried while disabled'); },
    } as never }));
    expect(result).toBeNull();
    expect(publishTransactionGenerationForDocument).not.toHaveBeenCalled();
  });

  it('publishes the existing normalized rows only for the verified selected bytes', async () => {
    vi.stubEnv('EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED', '1');
    const source = await resolveSpreadsheetProcessingSource(input());
    expect(source).toMatchObject({ sourceArtifactId: 'artifact-1',
      sourceSha256, authorityVersion: '2', processingAttemptId: 'job-1' });
    await expect(publishSpreadsheetGenerationFromProcessing(input()))
      .resolves.toEqual({ generationId: 'generation-1', rowCount: 1 });
    expect(publishTransactionGenerationForDocument).toHaveBeenCalledWith(expect.objectContaining({
      sourceArtifactId: 'artifact-1', sourceAuthorityVersion: '2', requestKey: 'job-1',
      extracted: normalized,
    }));
  });

  it.each([
    ['unverified identity', { processingIdentity: { status: 'unavailable' } }],
    ['changed storage version', { storageVersionAfterDownload: 'version-2' }],
    ['changed downloaded bytes', { sourceBytes: new TextEncoder().encode('other workbook').buffer }],
    ['another document', { documentId: 'doc-2' }],
    ['another storage path', { storagePath: 'org-1/other.xlsx' }],
  ])('refuses %s before publication', async (_label, override) => {
    vi.stubEnv('EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED', '1');
    await expect(publishSpreadsheetGenerationFromProcessing(input(override)))
      .rejects.toThrow();
    expect(publishTransactionGenerationForDocument).not.toHaveBeenCalled();
  });

  it('refuses an unselected source and incomplete workbook without publication', async () => {
    vi.stubEnv('EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED', '1');
    await expect(publishSpreadsheetGenerationFromProcessing(input({}, 'artifact-2')))
      .rejects.toThrow(/not the selected source/);
    await expect(publishSpreadsheetGenerationFromProcessing(input({
      extractionPayload: { extraction: { mode: 'spreadsheet', content_layers_v1: {
        spreadsheet: { workbook: { row_limit_reached: true }, normalized_transaction_data: normalized },
      } } },
    }))).rejects.toThrow(/Complete normalized/);
    expect(publishTransactionGenerationForDocument).not.toHaveBeenCalled();
  });

  it('refuses complete publication when an eligible ninth sheet was not parsed', async () => {
    vi.stubEnv('EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED', '1');
    const source = utils.book_new();
    for (let index = 1; index <= 9; index += 1) {
      const rows = index === 1 || index === 9
        ? [['Transaction #', 'Invoice #', 'Quantity', 'Line Total'], [`TX-${index}`, 'INV-1', 1, 10]]
        : [['Notes'], [`Nontransaction sheet ${index}`]];
      utils.book_append_sheet(source, utils.aoa_to_sheet(rows), `Sheet ${index}`);
    }
    const buffer = write(source, { type: 'buffer', bookType: 'xlsx' });
    const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const workbook = await parseWorkbook(bytes);
    const extracted = normalizeTransactionData({ workbook, detectedSheets: detectSheets(workbook) });
    expect(workbook.gaps.some((gap) => gap.category === 'sheet_limit_applied')).toBe(true);
    expect(extracted.records.some((record) => record.transaction_number === 'TX-9')).toBe(false);

    await expect(publishSpreadsheetGenerationFromProcessing(input({
      extractionPayload: { extraction: { mode: 'spreadsheet', content_layers_v1: {
        spreadsheet: { workbook, normalized_transaction_data: extracted },
      } } },
    }, 'artifact-1', bytes))).rejects.toThrow(/Complete normalized/);
    expect(publishTransactionGenerationForDocument).not.toHaveBeenCalled();
  });

  it('bounds extra synchronous publication requests for large workbooks', async () => {
    vi.stubEnv('EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED', '1');
    const many = Array.from({ length: 3001 }, (_, i) => ({ ...normalized.records[0], id: `row:${i}` }));
    await expect(publishSpreadsheetGenerationFromProcessing(input({
      extractionPayload: { extraction: { mode: 'spreadsheet', content_layers_v1: {
        spreadsheet: { workbook: { row_limit_reached: false },
          normalized_transaction_data: { ...normalized, row_count: many.length, records: many } },
      } } },
    }))).rejects.toThrow(/Complete normalized/);
    expect(publishTransactionGenerationForDocument).not.toHaveBeenCalled();
  });
});
