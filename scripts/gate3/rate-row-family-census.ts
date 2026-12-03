/**
 * Gate 3 rate-row family census. For each contract/price-sheet PDF named on
 * the command line, runs production extraction (with a provenance context)
 * and the production pipeline, then reports which consumer rate-row family
 * contract intelligence selected and how the contract_rate_rows candidates
 * would classify: counts only, never row text or values.
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/rate-row-family-census.ts -- <out.json> <pdf>...
 * Never connects to any database.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { extractDocument } from '@/lib/server/documentExtraction';
import { buildContractRateRowCandidates } from '@/lib/server/contractRateRowPublication';
import { runDocumentPipeline } from '@/lib/pipeline/documentPipeline';

const DOC = '30000000-0000-4000-8000-000000000003';
const ART = '30000000-0000-4000-8000-000000000002';

function countBy<T>(values: readonly T[], key: (value: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const value of values) out[key(value)] = (out[key(value)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

async function census(pdfPath: string): Promise<Record<string, unknown>> {
  const name = pdfPath.split(/[\\/]/).pop()!;
  const bytes = readFileSync(pdfPath);
  const started = Date.now();
  const payload = await extractDocument(
    { id: DOC, title: 'census', name, document_type: 'contract', storage_path: pdfPath },
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    'application/pdf', name, { sourceArtifactId: ART, sourceDocumentId: DOC },
  );
  if (process.env.CENSUS_PAYLOAD_DIR) {
    // Cached for reuse by the document qualification tooling (never committed).
    writeFileSync(`${process.env.CENSUS_PAYLOAD_DIR}/${createHash('sha256').update(bytes).digest('hex')}.json`,
      JSON.stringify(payload), 'utf8');
  }
  const run = (pages: readonly number[] | null) => {
    const pipeline = runDocumentPipeline({
      documentId: DOC, documentType: 'contract', documentName: name, documentTitle: 'census',
      projectName: 'census', extractionData: structuredClone(payload) as unknown as Record<string, unknown>, relatedDocs: [],
      ...(pages && pages.length > 0
        ? { rateSchedulePageHints: [...pages], rateSchedulePageRanges: pages.map((p) => ({ start: p, end: p })) }
        : {}),
    });
    const record = pipeline.contractAnalysis?.pricing_scope_record ?? null;
    const rows = pipeline.contractAnalysis?.rate_schedule_rows ?? [];
    let candidates: Array<{ fact: Record<string, unknown> }> = [];
    if (record) {
      const bound = structuredClone(payload) as unknown as { extraction: Record<string, unknown> };
      bound.extraction.diagnostics = { ...(bound.extraction.diagnostics as Record<string, unknown> | undefined ?? {}), contract_pricing_scope_v1: record };
      candidates = buildContractRateRowCandidates({ payload: bound as unknown as Record<string, unknown>, consumerRows: rows }) as typeof candidates;
    }
    const provisional = pipeline.contractAnalysis?.pricing_source_eligibility?.scope.provisionalPages ?? [];
    return {
      summary: {
        family: record?.source_family ?? null,
        scope_kind: record?.scope_kind ?? null,
        priced_pages: record?.priced_pages ?? [],
        consumer_rows: rows.length,
        rows_by_kind: countBy(rows, (row) => row.source_kind ?? 'unknown'),
        rate_status: countBy(rows, (row) => row.rate_authority?.status ?? (row.rate == null ? 'null_rate' : 'read')),
        candidates_by_status: countBy(candidates, (c) => String(c.fact.status)),
      },
      provisional: [...provisional],
      capture_state: record?.capture_state ?? null,
    };
  };
  const unguided = run(null);
  // The operator confirming exactly the pages the system proposes.
  const guided = unguided.provisional.length > 0 ? run(unguided.provisional) : null;
  const tables = ((payload as any).extraction?.content_layers_v1?.pdf?.tables?.tables ?? []) as Array<{ rows: Array<{ cells: Array<{ source?: string }> }> }>;
  return {
    file: name,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    seconds: Math.round((Date.now() - started) / 1000),
    capture_state: unguided.capture_state,
    unguided: unguided.summary,
    proposed_pages: unguided.provisional,
    guided_by_proposed_pages: guided?.summary ?? null,
    pdf_tables: tables.length,
    pdf_table_cells_by_source: countBy(tables.flatMap((t) => t.rows.flatMap((r) => r.cells)), (cell) => cell.source ?? 'unknown'),
  };
}

async function main(): Promise<void> {
  const [outPath, ...pdfs] = process.argv.slice(2).filter((a) => a !== '--');
  if (!outPath || pdfs.length === 0) throw new Error('usage: <out.json> <pdf>...');
  const results: Array<Record<string, unknown>> = [];
  for (const pdf of pdfs) {
    try {
      results.push(await census(pdf));
    } catch (error) {
      results.push({ file: pdf.split(/[\\/]/).pop(), error: error instanceof Error ? error.message.slice(0, 200) : String(error) });
    }
    writeFileSync(outPath, `${JSON.stringify(results, null, 1)}\n`, 'utf8');
    console.error(`[census] ${results.length}/${pdfs.length} ${JSON.stringify(results.at(-1))}`);
  }
}

void main();
