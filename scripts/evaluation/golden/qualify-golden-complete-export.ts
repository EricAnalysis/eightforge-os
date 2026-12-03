/**
 * Golden / Williamson County full-population qualification (V1 final qualification).
 *
 * Runs the PRODUCTION extraction path (extractDocument -> spreadsheet
 * normalizeTransactionData; invoice PDFs -> typed invoice fields) over the
 * owner-supplied complete Golden export and asserts expectations derived from
 * the source itself, never from model output:
 *
 *   G1  identity: the workbook is the pinned owner export (sha256), and the
 *       invoice PDFs are the manifest-pinned sources;
 *   G2  survival: every data row becomes one record with a unique source row;
 *       repeated ticket numbers do not collapse (an exact duplicate source row
 *       stays two records);
 *   G3  populations: eligibility values are preserved as written (Eligible,
 *       In Scope, Void, Out of Scope) and uninvoiced rows are kept;
 *   G4  invoices: per-invoice extended cost from the workbook equals the
 *       extracted invoice total for every invoice whose PDF is present;
 *   G5  lineage: the export minus invoice 2026-007 reproduces the authoritative
 *       fixture rollups pinned in goldenTransactionFixtureManifest.json;
 *   G6  repeatability: a second extraction yields byte-identical records.
 *
 * Usage (corpus root holding "Golden Project-Williamson"):
 *   GOLDEN_COMPLETE_EXPORT_ROOT=<root> npx vite-node --config vitest.config.ts \
 *     scripts/evaluation/golden/qualify-golden-complete-export.ts <out.json>
 * Never connects to a database; writes only <out.json>.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractDocument } from '@/lib/server/documentExtraction';
import manifest from '@/lib/evaluation/goldenTransactionFixtureManifest.json';

const EXPORT = { file: 'ticket_query_20261118_191925.xlsx', sha256: '958cbb2bd3a5e73205304e09385c1f527b2fc162181eb882080cc7a9093ac5f7' };
const INVOICES = [
  { number: '2026-002', file: 'Aftermath-Williamson Co invoice - ROW and LH .xlsx - 2026-002_01INV_InvoiceCover.pdf',
    sha256: 'af399fea21ba2bca5c0381de2289a564e924e252553403c311c0486fa0723282' },
  { number: '2026-003', file: 'Aftermath-Williamson Co invoice - thru 3.4.26.xlsx - 2026-003_01INV_InvoiceCover.pdf',
    sha256: 'a530233b65956a5d267320bea2b43c248442e4ab98d762fba8b725549ab255c0' },
] as const;
// Derived from the export itself (independent openpyxl profile, 2026-11-21).
const EXPECT = {
  rows: 5233, tickets: 2558, uninvoiced: 283,
  eligibility: { Eligible: 5150, 'In Scope': 77, Void: 4, 'Out of Scope': 2 } as Record<string, number>,
  invoices: { '2026-002': 534757.1, '2026-003': 280802.25, '2026-007': 60120.5 } as Record<string, number>,
  duplicateSourceRowTicket: '330077-2664-53159',
};

type Rec = Record<string, any>;
const cents = (n: number) => Math.round(n * 100);
const bytesOf = (path: string) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function extractWorkbook(path: string): Promise<Rec> {
  const payload = await extractDocument({ id: '44000000-0000-4000-8000-000000000001', title: EXPORT.file, name: EXPORT.file, document_type: 'transaction_data',
    storage_path: `t/${EXPORT.file}` }, bytesOf(path), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', EXPORT.file,
    { sourceArtifactId: '44000000-0000-4000-8000-000000000002', sourceDocumentId: '44000000-0000-4000-8000-000000000001' });
  return (payload.extraction.content_layers_v1 as Rec)?.spreadsheet?.normalized_transaction_data;
}

async function main(): Promise<void> {
  const root = process.env.GOLDEN_COMPLETE_EXPORT_ROOT;
  const out = process.argv[2];
  if (!root || !out) throw new Error('GOLDEN_COMPLETE_EXPORT_ROOT and <out.json> are required');
  const dir = join(root, 'Golden Project-Williamson');
  const checks: Array<{ id: string; pass: boolean; detail: unknown }> = [];
  const check = (id: string, pass: boolean, detail: unknown) => checks.push({ id, pass, detail });

  const wbPath = join(dir, EXPORT.file);
  const wbSha = existsSync(wbPath) ? sha(wbPath) : null;
  check('G1_workbook_identity', wbSha === EXPORT.sha256, { file: EXPORT.file, sha256: wbSha });
  if (wbSha !== EXPORT.sha256) { writeFileSync(out, JSON.stringify({ checks }, null, 1)); throw new Error('workbook identity'); }

  const td = await extractWorkbook(wbPath);
  const recs = td.records as Rec[];
  const raw = (r: Rec, k: string) => r.raw_row?.[k];
  const ticketsOf = (rs: Rec[]) => new Set(rs.map((r) => String(raw(r, 'Ticket No'))));
  const sourceRows = new Set(recs.map((r) => `${r.source_sheet_name}#${r.source_row_number}`));
  const dupRecords = recs.filter((r) => String(raw(r, 'Ticket No')) === EXPECT.duplicateSourceRowTicket);
  check('G2_every_row_survives', td.row_count === EXPECT.rows && recs.length === EXPECT.rows && !td.row_limit_reached,
    { row_count: td.row_count, records: recs.length, row_limit_reached: td.row_limit_reached });
  check('G2_unique_source_rows', sourceRows.size === recs.length, { distinct_source_rows: sourceRows.size });
  check('G2_tickets_not_collapsed', ticketsOf(recs).size === EXPECT.tickets, { distinct_tickets: ticketsOf(recs).size });
  check('G2_exact_duplicate_row_kept_twice', dupRecords.length === 2,
    { ticket: EXPECT.duplicateSourceRowTicket, records: dupRecords.length, source_rows: dupRecords.map((r) => r.source_row_number) });

  const elig: Record<string, number> = {};
  for (const r of recs) { const e = String(r.eligibility ?? raw(r, 'Eligibility') ?? ''); elig[e] = (elig[e] ?? 0) + 1; }
  check('G3_eligibility_preserved_as_written', JSON.stringify(Object.entries(elig).sort()) === JSON.stringify(Object.entries(EXPECT.eligibility).sort()),
    { eligibility: elig, rollup_eligible: td.rollups.eligible_count, rollup_ineligible: td.rollups.ineligible_count });
  const uninvoiced = recs.filter((r) => !r.invoice_number);
  check('G3_uninvoiced_kept', uninvoiced.length === EXPECT.uninvoiced, { uninvoiced: uninvoiced.length });

  const byInvoice: Record<string, number> = {};
  for (const r of recs) if (r.invoice_number) byInvoice[r.invoice_number] = (byInvoice[r.invoice_number] ?? 0) + cents(Number(r.extended_cost ?? 0));
  check('G4_workbook_invoice_totals', Object.entries(EXPECT.invoices).every(([k, v]) => byInvoice[k] === cents(v)),
    Object.fromEntries(Object.entries(byInvoice).map(([k, v]) => [k, v / 100])));
  for (const inv of INVOICES) {
    const p = join(dir, inv.file);
    const s = existsSync(p) ? sha(p) : null;
    if (s !== inv.sha256) { check(`G4_invoice_${inv.number}_source`, false, { present: s !== null, sha256: s }); continue; }
    const docId = `44000000-0000-4000-8000-0000000001${inv.number.slice(-2)}`;
    const payload = await extractDocument({ id: docId, title: inv.file, name: inv.file, document_type: 'invoice',
      storage_path: `t/${inv.number}.pdf` }, bytesOf(p), 'application/pdf', inv.file,
      { sourceArtifactId: `44000000-0000-4000-8000-0000000002${inv.number.slice(-2)}`, sourceDocumentId: docId });
    const typed = (payload.fields.typed_fields ?? {}) as Rec;
    const total = Number(typed.total_amount ?? NaN);
    check(`G4_invoice_${inv.number}_total_matches_workbook`, cents(total) === byInvoice[inv.number],
      { pdf_sha256: s, extracted_total: total, workbook_total: (byInvoice[inv.number] ?? 0) / 100, invoice_number: typed.invoice_number ?? null });
  }
  check('G4_invoice_2026-007_pdf', false, { status: 'source_unavailable', note: 'invoice 2026-007 PDF is not in the corpus; workbook rows only' });

  const prior = recs.filter((r) => r.invoice_number !== '2026-007');
  const cydByTicket = new Map<string, number>();
  for (const r of prior) {
    const e = String(raw(r, 'Eligibility') ?? '');
    if (e === 'Out of Scope' || e === 'Void') continue;
    const t = String(raw(r, 'Ticket No'));
    if (!cydByTicket.has(t)) cydByTicket.set(t, Number(r.cyd ?? 0));
  }
  const a = manifest.authoritative_expected_rollups;
  const lineage = {
    row_count: prior.length, total_extended_cost: prior.reduce((s, r) => s + cents(Number(r.extended_cost ?? 0)), 0) / 100,
    total_transaction_quantity: prior.reduce((s, r) => s + Number(r.transaction_quantity ?? 0), 0),
    total_tickets: ticketsOf(prior).size, uninvoiced_row_count: prior.filter((r) => !r.invoice_number).length,
    ticket_grain_cyd_excluding_void_and_out_of_scope: [...cydByTicket.values()].reduce((s, v) => s + v, 0),
  };
  check('G5_lineage_to_authoritative_fixture', lineage.row_count === a.row_count && cents(lineage.total_extended_cost) === cents(a.total_extended_cost)
    && lineage.total_transaction_quantity === a.total_transaction_quantity && lineage.total_tickets === a.total_tickets
    && lineage.uninvoiced_row_count === a.uninvoiced_row_count && lineage.ticket_grain_cyd_excluding_void_and_out_of_scope === a.ticket_grain_cyd,
    { derived: lineage, manifest: { row_count: a.row_count, total_extended_cost: a.total_extended_cost, total_transaction_quantity: a.total_transaction_quantity,
      total_tickets: a.total_tickets, uninvoiced_row_count: a.uninvoiced_row_count, ticket_grain_cyd: a.ticket_grain_cyd } });

  const again = await extractWorkbook(wbPath);
  const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
  check('G6_repeatable', digest(again.records) === digest(recs) && digest(again.rollups) === digest(td.rollups),
    { records_sha256: digest(recs), rollups_sha256: digest(td.rollups) });

  const rollups = { total_tickets: td.rollups.total_tickets, total_extended_cost: td.rollups.total_extended_cost,
    total_transaction_quantity: td.rollups.total_transaction_quantity, total_cyd_ticket_grain: td.rollups.total_cyd_ticket_grain,
    uninvoiced_line_count: td.rollups.uninvoiced_line_count, distinct_invoice_numbers: td.rollups.distinct_invoice_numbers };
  writeFileSync(out, JSON.stringify({ export: EXPORT, rollups, checks }, null, 1));
  const failed = checks.filter((c) => !c.pass && !String(c.id).startsWith('G4_invoice_2026-007'));
  console.log(checks.map((c) => `${c.pass ? 'PASS' : 'FAIL'} ${c.id}`).join('\n'));
  if (failed.length) process.exitCode = 1;
}
void main();
