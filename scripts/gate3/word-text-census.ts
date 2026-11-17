/**
 * Gate 3 Word / plain-text census: runs real files through the production
 * extraction path (Word extraction enabled for this process only) and reports,
 * per file, the evidence coverage record, section signals, located claim spans
 * and the A2 normalization candidates that would be published. Read-only:
 * never connects to a database. The database verdicts come from the
 * qualification SQL (generate-document-qualification-sql.ts).
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/word-text-census.ts -- <document_type> <file>...
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { extractDocument } from '@/lib/server/documentExtraction';
import { buildNormalizationCandidates } from '@/lib/server/sourceBoundNormalizationPublication';

const ORG = '30000000-0000-4000-8000-000000000001';
const DOC = '30000000-0000-4000-8000-000000000101';
const ART = '30000000-0000-4000-8000-000000000201';

function mediaTypeFor(fileName: string): string {
  const extension = fileName.split('.').pop()?.toLowerCase();
  if (extension === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (extension === 'doc') return 'application/msword';
  return 'text/plain';
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  const [documentType, ...files] = args;
  if (!documentType || files.length === 0) throw new Error('usage: <document_type> <file>...');
  process.env.EIGHTFORGE_WORD_EXTRACTION_ENABLED = '1';
  for (const file of files) {
    const bytes = readFileSync(file);
    const name = basename(file);
    const payload = await extractDocument(
      { id: DOC, title: name, name, document_type: documentType, storage_path: `census/${name}` } as never,
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      mediaTypeFor(name), name, { sourceArtifactId: ART, sourceDocumentId: DOC } as never,
    ) as unknown as Record<string, any>;
    const extraction = payload.extraction ?? {};
    const evidence = extraction.evidence_v1 ?? {};
    const candidates = buildNormalizationCandidates({ organizationId: ORG, documentId: DOC, sourceArtifactId: ART, payload });
    console.log(JSON.stringify({
      file: name,
      mode: extraction.mode,
      coverage: extraction.content_layers_v1?.document_text_coverage_v1 ?? null,
      page_text_characters: (evidence.page_text ?? []).map((page: { text: string }) => [...page.text].length),
      section_signals: Object.fromEntries(['time_and_materials_present', 'fema_reference_present', 'permit_or_tdec_reference_present']
        .map((key) => [key, evidence.section_signals?.[key] ?? null])),
      claim_spans: (evidence.claim_spans ?? []).map((span: { source_path: string[]; transform: string; quote?: string }) =>
        [span.source_path.at(-1), span.transform, span.quote ?? null]),
      claim_withholdings: (evidence.claim_withholdings ?? []).map((w: { source_path: string[]; reason: string }) =>
        [w.source_path.at(-1), w.reason]),
      candidates: candidates.length,
      candidates_with_reference: candidates.filter((candidate: { evidence_ref?: string | null }) => candidate.evidence_ref).length,
    }));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
