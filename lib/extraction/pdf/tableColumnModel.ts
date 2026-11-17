import type { PdfLayoutLine, PdfToken } from '@/lib/extraction/pdf/extractText';

/**
 * Native PDF table column model (Gate 3, pdf_table_column_model_v1).
 *
 * The header block is the run of digit-free text lines directly above a
 * table's first data line (at most four lines, each within 18pt of the line
 * below it). Its tokens are grouped into columns by horizontal overlap, so a
 * multirow header ("Hourly" / "Rate" / "($)") is one column whose label is
 * read top to bottom, left to right. Data tokens are then:
 *   * associated to rows by geometry: each token belongs to the row whose
 *     anchor line (the row's first line) is nearest vertically, by a 1.5x
 *     margin; tokens between two anchors must all go to one of them; a token
 *     above the first or below the last anchor belongs to that outermost row;
 *   * aligned to columns: a token fits a column when it lies strictly between
 *     the neighbouring columns' header spans (left of the next header, right
 *     of the previous one); it must fit exactly one column.
 * Anything ambiguous leaves the row without aligned cells (with the reason).
 * Native text only; every token must carry its layout observation id.
 *
 * The A2 database proof recomputes the columns, association and alignment from
 * the table-observation sidecar (extraction_authority_private.
 * a2_table_rate_row_reason, structural_table.semantic_roles@2); it never trusts
 * the stored labels, cells or roles.
 */
export const PDF_TABLE_COLUMN_MODEL_VERSION = 'pdf_table_column_model_v1' as const;

export const TABLE_HEADER_MAX_LINES = 4;
export const TABLE_HEADER_MAX_LINE_GAP = 18;
export const TABLE_ROW_ASSOCIATION_MARGIN = 1.5;
/** A header observation sits above the first row's anchor, within this distance. */
export const TABLE_HEADER_MAX_RISE = 72;

export interface PdfTableColumnHeader {
  column_index: number;
  label: string;
  x_min: number;
  x_max: number;
  source_observation_ids: string[];
}

export interface PdfTableColumnModel {
  version: typeof PDF_TABLE_COLUMN_MODEL_VERSION;
  header_line_count: number;
  columns: PdfTableColumnHeader[];
}

export interface PdfTableAlignedCell {
  column_index: number;
  text: string;
  source_observation_ids: string[];
}

export type PdfTableRowAlignment = {
  anchor_observation_ids?: string[];
  aligned_cells?: PdfTableAlignedCell[];
  alignment_issue?: string;
};

type Box = { id: string; text: string; x_min: number; x_max: number; yc: number };

function box(token: PdfToken): Box | null {
  const text = token.text.trim();
  if (!text || typeof token.observation_id !== 'string' || token.source !== 'pdfjs') return null;
  return { id: token.observation_id, text, x_min: token.x, x_max: token.x + token.width, yc: token.y + token.height / 2 };
}

/** Top to bottom (PDF y grows upward), then left to right. */
function readingOrder(left: Box, right: Box): number {
  return right.yc - left.yc || left.x_min - right.x_min;
}

/** The column band: strictly between the previous header's right edge and the next header's left edge. */
function fits(token: { x_min: number; x_max: number }, columns: readonly PdfTableColumnHeader[], k: number): boolean {
  return (k === 0 || token.x_min > columns[k - 1].x_max) && (k === columns.length - 1 || token.x_max < columns[k + 1].x_min);
}

/**
 * The header block: digit-free lines directly above the first data line, each
 * within the gap limit of the line below, and never starting left of the
 * table's own data (a paragraph at the page margin is not a header).
 */
function headerBlock(lines: readonly PdfLayoutLine[], firstDataLineIndex: number, dataMinX: number): PdfLayoutLine[] {
  const block: PdfLayoutLine[] = [];
  let below = lines[firstDataLineIndex];
  for (let i = firstDataLineIndex - 1; i >= 0 && block.length < TABLE_HEADER_MAX_LINES; i -= 1) {
    const line = lines[i];
    const tokens = line.tokens.filter((token) => token.text.trim().length > 0);
    if (tokens.length === 0 || tokens.some((token) => /\d/.test(token.text) || token.x < dataMinX)) break;
    const gap = line.y - below.y;
    if (!(gap > 0 && gap <= TABLE_HEADER_MAX_LINE_GAP)) break;
    block.unshift(line);
    below = line;
  }
  return block;
}

/** Header tokens grouped by horizontal overlap (a maximal overlap chain per column). */
function headerColumns(tokens: readonly Box[]): PdfTableColumnHeader[] {
  const sorted = [...tokens].sort((a, b) => a.x_min - b.x_min || readingOrder(a, b));
  const groups: Box[][] = [];
  let reach = -Infinity;
  for (const token of sorted) {
    if (groups.length > 0 && token.x_min < reach) {
      groups[groups.length - 1].push(token);
      reach = Math.max(reach, token.x_max);
    } else {
      groups.push([token]);
      reach = token.x_max;
    }
  }
  return groups.map((group, column_index) => {
    const ordered = [...group].sort(readingOrder);
    return {
      column_index,
      label: ordered.map((t) => t.text).join(' '),
      x_min: Math.min(...group.map((t) => t.x_min)),
      x_max: Math.max(...group.map((t) => t.x_max)),
      source_observation_ids: ordered.map((t) => t.id),
    };
  });
}

export function buildPdfTableColumnModel(params: Readonly<{
  pageLines: readonly PdfLayoutLine[];
  firstDataLineIndex: number;
  /** Observations already cited by earlier tables' cells: never header evidence. */
  excludedObservationIds?: ReadonlySet<string>;
  rows: ReadonlyArray<Readonly<{ anchorLineIndex: number; tokens: readonly PdfToken[]; cellObservationIds: readonly (readonly string[] | undefined)[] }>>;
}>): { column_model: PdfTableColumnModel | null; rows: PdfTableRowAlignment[]; model_issue: string | null } {
  const none = (issue: string) => ({ column_model: null, rows: params.rows.map(() => ({})), model_issue: issue });
  const cited = new Set(params.rows.flatMap((row) => row.cellObservationIds.flatMap((ids) => [...(ids ?? [])])));
  const dataXs = params.rows.flatMap((row) => row.tokens.filter((t) => cited.has(String(t.observation_id ?? ''))).map((t) => t.x));
  if (dataXs.length === 0) return none('observation_missing');
  const block = headerBlock(params.pageLines, params.firstDataLineIndex, Math.min(...dataXs));
  if (block.length === 0) return none('header_missing');
  const headerTokens = block.flatMap((line) => line.tokens.filter((t) => t.text.trim().length > 0));
  const headerBoxes = headerTokens.map(box);
  if (headerBoxes.some((b) => b === null)) return none('header_observation_missing');
  if (headerBoxes.some((b) => params.excludedObservationIds?.has(b!.id))) return none('header_observation_reused');
  const columns = headerColumns(headerBoxes as Box[]);
  const column_model: PdfTableColumnModel = {
    version: PDF_TABLE_COLUMN_MODEL_VERSION, header_line_count: block.length, columns,
  };

  // The row inventory: exactly the observations the published cells cite.
  const issue = (message: string) => ({ column_model, rows: params.rows.map(() => ({ alignment_issue: message })), model_issue: null });
  const byId = new Map<string, Box>();
  for (const row of params.rows) for (const token of row.tokens) { const b = box(token); if (b) byId.set(b.id, b); }
  const inventory: Box[][] = [];
  for (const row of params.rows) {
    if (row.cellObservationIds.some((ids) => !ids || ids.length === 0)) return issue('observation_missing');
    const ids = row.cellObservationIds.flatMap((ids) => [...ids!]);
    const boxes = ids.map((id) => byId.get(id));
    if (boxes.some((b) => !b)) return issue('observation_missing');
    inventory.push(boxes as Box[]);
  }
  const anchors = params.rows.map((row, r) => {
    const line = params.pageLines[row.anchorLineIndex];
    const lineIds = new Set<string>(line.tokens.map((t) => String(t.observation_id ?? '')));
    return inventory[r].filter((b) => lineIds.has(b.id));
  });
  if (anchors.some((a) => a.length === 0)) return issue('anchor_missing');
  const anchorY = anchors.map((a) => a.reduce((sum, b) => sum + b.yc, 0) / a.length);
  const anchorIds = new Set(anchors.flat().map((b) => b.id));
  const top = Math.max(...anchorY);
  const bottom = Math.min(...anchorY);
  if ((headerBoxes as Box[]).some((b) => b.yc <= top || b.yc - top > TABLE_HEADER_MAX_RISE)) return none('header_unaligned');

  // Association: nearest anchor by a margin.
  const ambiguous = new Set<number>();
  const assigned = new Map<string, number>();
  const all = inventory.flat();
  for (const token of all) {
    const ranked = anchorY.map((y, r) => ({ r, d: Math.abs(token.yc - y) })).sort((a, b) => a.d - b.d || a.r - b.r);
    if (ranked.length === 1 || token.yc >= top || token.yc <= bottom
      || (ranked[1].d > 0 && ranked[0].d * TABLE_ROW_ASSOCIATION_MARGIN <= ranked[1].d)) {
      assigned.set(token.id, ranked[0].r);
    } else {
      ambiguous.add(ranked[0].r); ambiguous.add(ranked[1].r);
    }
  }
  // Tokens between two consecutive anchors go to one of them, never split.
  const order = anchorY.map((y, r) => ({ y, r })).sort((a, b) => b.y - a.y || a.r - b.r);
  for (let k = 0; k + 1 < order.length; k += 1) {
    const [upper, lower] = [order[k], order[k + 1]];
    const between = all.filter((t) => !anchorIds.has(t.id) && t.yc < upper.y && t.yc > lower.y);
    const owners = new Set(between.map((t) => assigned.get(t.id) ?? -1));
    if (owners.size > 1 || owners.has(-1)) { ambiguous.add(upper.r); ambiguous.add(lower.r); }
  }

  const rows = params.rows.map((_, r): PdfTableRowAlignment => {
    const anchor_observation_ids = anchors[r].map((b) => b.id);
    if (ambiguous.has(r)) return { anchor_observation_ids, alignment_issue: 'association_ambiguous' };
    const mine = all.filter((t) => assigned.get(t.id) === r);
    const cells = new Map<number, Box[]>();
    for (const token of mine) {
      const hits = columns.filter((_, k) => fits(token, columns, k));
      if (hits.length !== 1) return { anchor_observation_ids, alignment_issue: 'token_unaligned' };
      cells.set(hits[0].column_index, [...(cells.get(hits[0].column_index) ?? []), token]);
    }
    const aligned_cells = [...cells.entries()].sort(([a], [b]) => a - b).map(([column_index, tokens]) => {
      const ordered = [...tokens].sort(readingOrder);
      return { column_index, text: ordered.map((t) => t.text).join(' '), source_observation_ids: ordered.map((t) => t.id) };
    });
    return { anchor_observation_ids, aligned_cells };
  });
  return { column_model, rows, model_issue: null };
}
