import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { extractWordDocumentText, wordDocumentFormat } from '@/lib/extraction/word/wordDocumentText';
import { extractDocument } from '@/lib/server/documentExtraction';

// Gate 3 Word / plain-text evidence: whole-text evidence with an honest
// coverage record; Word documents through the hardened reader (flag-gated).
const LEGACY_DOC = new URL('../extraction/__fixtures__/assessment/public-word-test01.doc', import.meta.url);
const SOP_DOCX = new URL('../../docs/testing/synthetic-fde-pilot/customer/documents/initial/04-operations-sop.docx', import.meta.url);

const bytesOf = (url: URL) => {
  const buffer = readFileSync(url);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
};
const textBytes = (text: string) => {
  const encoded = new TextEncoder().encode(text);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
};
type Payload = { extraction: { mode?: string; evidence_v1?: { page_text: Array<{ text: string; source_method: string }> };
  content_layers_v1?: { document_text_coverage_v1?: Record<string, unknown> } } };
async function extract(bytes: ArrayBuffer, name: string, mime: string, documentType = 'contract'): Promise<Payload> {
  return await extractDocument({ id: 'doc-1', title: name, name, document_type: documentType, storage_path: `t/${name}` },
    bytes, mime, name, { sourceArtifactId: 'artifact-1', sourceDocumentId: 'doc-1' }) as unknown as Payload;
}

afterEach(() => { delete process.env.EIGHTFORGE_WORD_EXTRACTION_ENABLED; });

describe('wordDocumentText', () => {
  it('recognizes Word formats by extension or media type only', () => {
    expect(wordDocumentFormat('a.docx', null)).toBe('docx');
    expect(wordDocumentFormat('a.bin', 'application/msword')).toBe('doc');
    expect(wordDocumentFormat('a.pdf', 'application/pdf')).toBeNull();
  });

  it('reads a legacy .doc body but never claims complete coverage for it', async () => {
    const word = await extractWordDocumentText(bytesOf(LEGACY_DOC), 'doc');
    expect(word.body.length).toBeGreaterThan(0);
    expect(word.characters).toBe([...word.body].length);
    expect(word.coverage.complete).toBe(false);
    expect(word.coverage.gaps).toContain('legacy_doc_media_unknown');
  });

  it('reads a .docx body and reports any content outside it as a coverage gap', async () => {
    const word = await extractWordDocumentText(bytesOf(SOP_DOCX), 'docx');
    expect(word.body).toMatch(/[A-Za-z]{2}/);
    expect(word.body.includes('\r')).toBe(false);
    expect(word.coverage.complete).toBe(word.coverage.gaps.length === 0);
    expect(word.coverage.gaps.includes('word_parts_outside_body')).toBe(word.partsWithText.length > 0);
  });

  it('refuses a file that is not the archive it claims to be', async () => {
    await expect(extractWordDocumentText(textBytes('not a zip'), 'docx')).rejects.toThrow();
  });
});

describe('plain-text evidence coverage', { timeout: 30000 }, () => {
  it('keeps the whole text as evidence (no silent 12k cut) and records complete coverage', async () => {
    const text = `Agreement for debris monitoring services.\n${'Line of scope text. '.repeat(1200)}\nFEMA reimbursable.`;
    expect(text.length).toBeGreaterThan(12000);
    const payload = await extract(textBytes(text), 'agreement.txt', 'text/plain');
    expect(payload.extraction.evidence_v1?.page_text).toEqual([expect.objectContaining({ text, source_method: 'text' })]);
    expect(payload.extraction.content_layers_v1?.document_text_coverage_v1).toEqual({
      parser: 'utf8_text_v1', source_method: 'text', page_count: 1, characters: [...text].length, complete: true, gaps: [] });
  });

  it('records lossy decoding and removed NUL characters as gaps', async () => {
    const lossy = new Uint8Array([...new TextEncoder().encode('Contract text '), 0xff, 0xfe, ...new TextEncoder().encode(' more')]);
    const lossyPayload = await extract(lossy.buffer as ArrayBuffer, 'lossy.txt', 'text/plain');
    expect(lossyPayload.extraction.content_layers_v1?.document_text_coverage_v1).toMatchObject({
      complete: false, gaps: ['text_decoding_lossy'] });
    const nulPayload = await extract(textBytes('Contract\u0000 text body'), 'nul.txt', 'text/plain');
    expect(nulPayload.extraction.evidence_v1?.page_text[0]?.text).toBe('Contract text body');
    expect(nulPayload.extraction.content_layers_v1?.document_text_coverage_v1).toMatchObject({
      complete: false, gaps: ['text_nul_removed'] });
  });
});

describe('Word documents in project extraction', { timeout: 30000 }, () => {
  it('stays a binary fallback while the flag is off (production unchanged)', async () => {
    const payload = await extract(bytesOf(SOP_DOCX), 'sop.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'permit');
    expect(payload.extraction.mode).toBe('binary_fallback');
    expect(payload.extraction.evidence_v1).toBeUndefined();
  });

  it('with the flag on, the body becomes one evidence page with its coverage record', async () => {
    process.env.EIGHTFORGE_WORD_EXTRACTION_ENABLED = '1';
    const payload = await extract(bytesOf(SOP_DOCX), 'sop.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'permit');
    expect(payload.extraction.mode).toBe('word');
    const page = payload.extraction.evidence_v1?.page_text[0];
    expect(page?.source_method).toBe('word');
    expect(payload.extraction.content_layers_v1?.document_text_coverage_v1).toMatchObject({
      parser: 'word_extractor_v1', source_method: 'word', page_count: 1, characters: [...(page?.text ?? '')].length });
  });

  it('a Word file the reader refuses falls back exactly as before', async () => {
    process.env.EIGHTFORGE_WORD_EXTRACTION_ENABLED = '1';
    const payload = await extract(textBytes('not a zip'), 'broken.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(payload.extraction.mode).toBe('binary_fallback');
  });
});

describe('non-paginated documents in the document pipeline', { timeout: 30000 }, () => {
  const pipelineInput = (extractionData: Record<string, unknown>) => ({
    documentId: 'doc-1', documentType: 'contract', documentName: 'agreement.txt', documentTitle: 'Agreement',
    projectName: 'Project', extractionData, relatedDocs: [],
  });

  it('runs a plain-text document (logical page, non-paginated) instead of rejecting it', async () => {
    const { runDocumentPipeline } = await import('@/lib/pipeline/documentPipeline');
    const payload = await extract(textBytes('AGREEMENT between the City of Springfield and Acme Debris Services LLC.\n'
      + 'The not to exceed amount is $50,000.00.'), 'agreement.txt', 'text/plain');
    expect(() => runDocumentPipeline(pipelineInput(payload as unknown as Record<string, unknown>) as never)).not.toThrow();
  });

  it('still refuses an uncoordinated page when capture is declared failed', async () => {
    const { runDocumentPipeline } = await import('@/lib/pipeline/documentPipeline');
    const payload = await extract(textBytes('AGREEMENT between the City and Acme LLC.'), 'agreement.txt', 'text/plain') as unknown as {
      extraction: Record<string, unknown> };
    payload.extraction.physical_page_provenance_v1 = { capture_state: 'capture_failed', source_artifact_id: 'artifact-1',
      total_physical_pages: null, pages: [] };
    expect(() => runDocumentPipeline(pipelineInput(payload as unknown as Record<string, unknown>) as never))
      .toThrow(/missing_required_coordinate/);
  });
});
