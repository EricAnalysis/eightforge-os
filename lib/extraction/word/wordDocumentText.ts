/**
 * Gate 3: Word document text for project documents (.docx, .doc).
 *
 * Reuses the hardened archive / OLE validation and the word-extractor reader
 * the workflow-assessment supporting-file path already qualified. Returns the
 * document BODY as one logical page of evidence text, plus an explicit
 * coverage record. Coverage is complete only when nothing outside the body
 * text could carry content the evidence does not hold:
 *   - headers, footers, footnotes, endnotes, comments and text boxes are empty;
 *   - a .docx carries no embedded media or objects (word/media/, word/embeddings/);
 *   - the format is .docx (a legacy .doc cannot be inspected for embedded media).
 * Incomplete coverage never blocks positive located proofs from the body; it
 * only means no verified negative can be drawn from this text (P-A).
 */
import WordExtractor from 'word-extractor';
import { validateArchive, validateOle } from '@/lib/extraction/assessmentSupportingFile';

export type WordDocumentFormat = 'docx' | 'doc';

export type WordCoverageGap =
  | 'word_parts_outside_body'
  | 'word_embedded_media'
  | 'legacy_doc_media_unknown'
  | 'word_body_empty';

export type WordDocumentText = Readonly<{
  format: WordDocumentFormat;
  body: string;
  /** Characters (Unicode code points) of the body text. */
  characters: number;
  /** Non-body parts that hold text; listed, never merged into the body. */
  partsWithText: readonly string[];
  coverage: Readonly<{ complete: boolean; gaps: readonly WordCoverageGap[] }>;
}>;

export function wordDocumentFormat(fileName: string, mimeType: string | null): WordDocumentFormat | null {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const mime = (mimeType ?? '').split(';')[0]!.trim().toLowerCase();
  if (extension === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (extension === 'doc' || mime === 'application/msword') return 'doc';
  return null;
}

/** Normalizes Word's paragraph separators to "\n" and drops U+0000 (jsonb cannot hold it); nothing else is rewritten. */
function normalizeWordText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
}

export async function extractWordDocumentText(bytes: ArrayBuffer | Uint8Array, format: WordDocumentFormat): Promise<WordDocumentText> {
  const buffer = Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const gaps: WordCoverageGap[] = [];
  if (format === 'docx') {
    const names = validateArchive(buffer, 'word/document.xml');
    if ([...names].some((name) => name.startsWith('word/media/') || name.startsWith('word/embeddings/'))) {
      gaps.push('word_embedded_media');
    }
  } else {
    validateOle(buffer);
    gaps.push('legacy_doc_media_unknown');
  }
  const document = await new WordExtractor().extract(buffer);
  const body = normalizeWordText(document.getBody());
  const parts: Array<[string, string]> = [
    ['headers_and_footers', document.getHeaders({ includeFooters: true })],
    ['footnotes', document.getFootnotes()],
    ['endnotes', document.getEndnotes()],
    ['comments', document.getAnnotations()],
    ['text_boxes', document.getTextboxes({ includeHeadersAndFooters: true, includeBody: true })],
  ];
  const partsWithText = parts.filter(([, text]) => text.trim().length > 0).map(([name]) => name);
  if (partsWithText.length > 0) gaps.push('word_parts_outside_body');
  if (!/[A-Za-z]{2}/.test(body)) gaps.push('word_body_empty');
  return {
    format, body, characters: [...body].length, partsWithText,
    coverage: { complete: gaps.length === 0, gaps },
  };
}
