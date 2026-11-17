import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PdfTable } from '@/lib/extraction/pdf/extractTables';
import { extractCleanStructuralRateRows } from '@/lib/contracts/exhibitARateTableRows';
import { extractDocument } from '@/lib/server/documentExtraction';

// Real staffing schedules from the training corpus (not committed). Set
// GATE3_POST_DISASTER_PDF and GATE3_MVSU_EXHIBIT_A_PDF to run.
const POST_DISASTER = process.env.GATE3_POST_DISASTER_PDF?.trim() || null;
const MVSU = process.env.GATE3_MVSU_EXHIBIT_A_PDF?.trim() || null;

async function tables(path: string): Promise<PdfTable[]> {
  const bytes = readFileSync(path);
  const name = path.split(/[\\/]/).pop()!;
  const payload = await extractDocument(
    { id: '30000000-0000-4000-8000-000000000003', title: name, name, document_type: 'contract', storage_path: path },
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), 'application/pdf', name,
    { sourceArtifactId: '30000000-0000-4000-8000-000000000002', sourceDocumentId: '30000000-0000-4000-8000-000000000003' },
  );
  return ((payload.extraction.content_layers_v1 as { pdf?: { tables?: { tables?: PdfTable[] } } }).pdf?.tables?.tables) ?? [];
}

const view = (rows: ReturnType<typeof extractCleanStructuralRateRows>) =>
  rows.map((r) => [r.description, r.unit, r.rate, r.rate_authority?.status]);

describe.skipIf(!POST_DISASTER)('Post Disaster staffing schedules (real PDF, pages 1-2)', () => {
  it('reads every hourly rate by role; estimated totals are never rates', async () => {
    const rows = extractCleanStructuralRateRows(await tables(POST_DISASTER!));
    expect(view(rows)).toEqual([
      // Page 1 (Grant Management): its header sits below a paragraph line,
      // which starts left of the table's data and is never header evidence.
      ['Project Manager', 'Hour', 142.5, 'read'],
      ['Senior Grant Management Consultant', 'Hour', 139.93, 'read'],
      ['Grant Management Consultant', 'Hour', 120, 'read'],
      ['Grant Management Analyst', 'Hour', 65, 'read'],
      // Page 2 (Debris Monitoring).
      ['Project Manager', 'Hour', 98.98, 'read'],
      ['Field Supervisor', 'Hour', 57.82, 'read'],
      ['Debris Monitors (Collection)', 'Hour', 36.26, 'read'],
      ['Debris Monitors (Disposal)', 'Hour', 36.26, 'read'],
      ['Debris Monitors (Bucket Trucks)', 'Hour', 36.26, 'read'],
      ['Debris Monitors (Bucket Trucks) Parks and Trails', 'Hour', 36.26, 'read'],
      ['Data Manager', 'Hour', 69, 'read'],
      ['Clerical Assistant', 'Hour', 30, 'read'],
      ['Automated Debris Monitoring System', 'Hour', 3, 'read'],
    ]);
    expect(rows.map((r) => r.rate)).not.toContain(377104);
    expect(rows.map((r) => r.rate)).not.toContain(138240);
    expect(rows.map((r) => r.rate)).not.toContain(67166.4);
    expect(rows.every((r) => r.table_cell_evidence?.unit_basis === 'rate_header')).toBe(true);
  }, 120_000);
});

describe.skipIf(!MVSU)('MVSU Exhibit A staffing schedule (real PDF, page 1)', () => {
  it('reads the $125.00 hourly rate; the $2,000.00 estimated total never replaces it', async () => {
    const rows = extractCleanStructuralRateRows(await tables(MVSU!));
    expect(view(rows)).toEqual([
      ['Operations Manager', 'Hour', 125, 'read'],
      ['Data Manager', 'Hour', 110, 'read'],
      ['Operations Manager (Mobilization/Demobilization)', 'Hour', 125, 'read'],
    ]);
    expect(rows.map((r) => r.rate)).not.toContain(2000);
  }, 120_000);
});
