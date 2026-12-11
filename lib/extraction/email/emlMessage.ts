/**
 * Native `.eml` evidence (V1, flag-gated by EIGHTFORGE_EMAIL_EXTRACTION_ENABLED).
 *
 * A bounded, deterministic RFC 5322 / MIME reader. It turns the original
 * message bytes into ONE evidence page (the existing A1/A2 page_text contract)
 * plus an `email_message_v1` provenance layer, so an auditor can replay any
 * evidence character back to the message:
 *
 *   - the raw bytes are read as latin1 (one char = one byte), so every
 *     `raw_range` is an exact BYTE range of the .eml;
 *   - a body's `part_char_range` indexes the NORMALIZED part text (transfer
 *     decoding, charset decoding, then the listed transforms, in order). It is
 *     never presented as a byte offset (offset_basis says which is which);
 *   - the header preamble is rendered from the PARSED outer MIME headers
 *     (authority 'file_header', still unauthenticated: no DKIM claim);
 *     header-looking lines inside the body (forwards, quotes) stay body text
 *     and are segmented as 'claimed_in_body', never message metadata.
 *
 * Fails closed: a structure it cannot read within the limits is REJECTED (no
 * evidence page); a readable message with anything it could not fully read
 * carries coverage gaps (complete = false), which withhold negatives only.
 * One body per multipart/alternative (text/plain preferred) avoids extracting
 * the same content twice. Attachments are inventoried (hash, size, type), never
 * extracted. No external parser dependency; closed charset set.
 */
import { createHash } from 'node:crypto';
import { htmlToEmailText } from './emailHtmlText';

export const EMAIL_PARSER = 'email_mime_v1' as const;
export const EMAIL_SEGMENT_RULES = ['outlook_forward@1', 'apple_forwarded@1', 'on_wrote@1'] as const;

export const EML_LIMITS = Object.freeze({
  maxBytes: 10 * 1024 * 1024,
  maxHeaderBytes: 256 * 1024,
  maxParts: 200,
  maxMultipartDepth: 8,
  maxTextChars: 1_000_000,
  maxHtmlChars: 1_000_000,
  maxThreadSegments: 256,
});

export type EmailRejectionReason =
  | 'email_size_exceeded'
  | 'email_header_size_exceeded'
  | 'email_header_malformed'
  | 'email_parts_exceeded'
  | 'email_depth_exceeded'
  | 'email_multipart_boundary_missing'
  | 'email_body_missing';

export type EmailGap =
  | 'email_multipart_unterminated'
  | 'email_transfer_encoding_unsupported'
  | 'email_transfer_encoding_invalid'
  | 'email_charset_unsupported'
  | 'email_header_charset_unsupported'
  | 'email_decoding_lossy'
  | 'email_html_derived_text'
  | 'email_attachments_not_extracted'
  | 'email_embedded_message_not_extracted'
  | 'email_unsafe_controls_removed'
  | 'email_bidi_controls_present'
  | 'email_text_truncated'
  | 'email_segments_truncated';

type PartRole = 'container' | 'body_text' | 'body_html' | 'body_alternative_unused' | 'attachment' | 'inline'
  | 'embedded_message';

export type EmailHeaderField = Readonly<{ name: string; value: string }>;

export type EmailTimestamp = Readonly<{
  raw: string;
  /** ISO UTC, only from a numeric offset or the closed abbreviation table. */
  utc: string | null;
  tz: 'resolved' | 'abbreviation' | 'unresolved';
}>;

export type EmailPartV1 = Readonly<{
  part_path: string;
  content_type: string;
  charset: string | null;
  transfer_encoding: string | null;
  disposition: string | null;
  filename: string | null;
  /** Exact byte range of the part's (still transfer-encoded) body in the .eml. */
  raw_range: readonly [number, number];
  decoded_sha256: string | null;
  decoded_bytes: number | null;
  role: PartRole;
}>;

export type EmailRenderedRangeV1 =
  | Readonly<{ kind: 'header_preamble'; header: string; page_range: readonly [number, number];
      offset_basis: 'decoded_header_value' }>
  | Readonly<{ kind: 'body'; part_path: string; page_range: readonly [number, number];
      part_char_range: readonly [number, number]; offset_basis: 'normalized_part_text';
      transforms: readonly string[] }>;

export type EmailThreadSegmentV1 = Readonly<{
  segment_id: string;
  depth: number;
  marker_rule: (typeof EMAIL_SEGMENT_RULES)[number];
  page_range: readonly [number, number];
  claimed: Readonly<{
    from: string | null; from_domain: string | null; to: string | null; cc: string | null;
    subject: string | null; date: EmailTimestamp | null;
  }>;
  /** Typed text inside the body: what the text says, never message metadata. */
  authority: 'claimed_in_body';
}>;

export type EmailAttachmentV1 = Readonly<{
  part_path: string;
  filename: string | null;
  declared_type: string;
  decoded_sha256: string | null;
  bytes: number | null;
  disposition: 'inventoried' | 'unsupported_type';
}>;

export type EmailMessageLayerV1 = Readonly<{
  schema_version: 1;
  source_sha256: string;
  parser: Readonly<{ name: typeof EMAIL_PARSER; rules: readonly string[] }>;
  headers: Readonly<{
    message_id: string | null;
    in_reply_to: string | null;
    references: readonly string[];
    from: string | null;
    to: string | null;
    cc: string | null;
    subject: string | null;
    date: EmailTimestamp | null;
    /** Exact byte range of the outer header block in the .eml. */
    raw_header_range: readonly [number, number];
    authority: 'file_header';
    authenticated: false;
  }>;
  parts: readonly EmailPartV1[];
  rendered_map: readonly EmailRenderedRangeV1[];
  root_segment: Readonly<{ page_range: readonly [number, number]; authority: 'file_header' }>;
  thread_segments: readonly EmailThreadSegmentV1[];
  chronology: 'resolved' | 'structural_only';
  attachments: readonly EmailAttachmentV1[];
}>;

export type EmlParseResult =
  | Readonly<{ status: 'rejected'; reason: EmailRejectionReason; source_sha256: string; bytes: number }>
  | Readonly<{
      status: 'parsed';
      source_sha256: string;
      bytes: number;
      /** The single evidence page (empty only when rejected). */
      text: string;
      characters: number;
      complete: boolean;
      gaps: readonly EmailGap[];
      layer: EmailMessageLayerV1;
    }>;

class Reject extends Error {
  constructor(readonly reason: EmailRejectionReason) { super(reason); }
}

const UNSAFE_CONTROLS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const HAS_UNSAFE_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const BIDI_CONTROLS_RE =/[‪-‮⁦-⁩‎‏]/;
const UNSUPPORTED_ATTACHMENT_RE = /^(application\/(x-msdownload|x-executable|x-sh|javascript|x-javascript|pkcs7-|x-pkcs7-|pgp-)|text\/(html|javascript)|image\/svg\+xml)/i;

/** Closed charset set -> WHATWG decoder label. */
function decoderLabel(charset: string | null): string | null {
  const c = (charset ?? 'us-ascii').trim().toLowerCase().replace(/^"|"$/g, '');
  if (c === 'utf-8' || c === 'utf8') return 'utf-8';
  if (c === 'us-ascii' || c === 'ascii') return 'utf-8';
  if (c === 'iso-8859-1' || c === 'latin1' || c === 'iso_8859-1' || c === 'windows-1252' || c === 'cp1252') return 'windows-1252';
  if (c === 'iso-8859-15') return 'iso-8859-15';
  return null;
}

function bytesOfLatin1(s: string): Uint8Array {
  return Uint8Array.from(Buffer.from(s, 'latin1'));
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Header block [start, end) and where the body starts, or null when there is no separator. */
function splitHeaderBlock(raw: string, start: number, end: number): { headerEnd: number; bodyStart: number } {
  if (raw.startsWith('\r\n', start)) return { headerEnd: start, bodyStart: start + 2 };
  if (raw.startsWith('\n', start)) return { headerEnd: start, bodyStart: start + 1 };
  const crlf = raw.indexOf('\r\n\r\n', start);
  const lf = raw.indexOf('\n\n', start);
  const candidates = [crlf >= 0 && crlf < end ? { h: crlf, b: crlf + 4 } : null, lf >= 0 && lf < end ? { h: lf, b: lf + 2 } : null]
    .filter((x): x is { h: number; b: number } => x !== null).sort((a, b) => a.h - b.h);
  if (candidates.length === 0) return { headerEnd: end, bodyStart: end };
  return { headerEnd: candidates[0]!.h, bodyStart: candidates[0]!.b };
}

function parseHeaderFields(block: string): EmailHeaderField[] | null {
  const fields: Array<{ name: string; value: string }> = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.length === 0) continue;
    if (/^[ \t]/.test(line)) {
      const last = fields[fields.length - 1];
      if (!last) return null;
      last.value += line;
      continue;
    }
    const m = /^([!-9;-~]+):(.*)$/.exec(line);
    if (!m) return null;
    fields.push({ name: m[1]!.toLowerCase(), value: m[2]! });
  }
  return fields;
}

function decodeBytes(bytes: Uint8Array, label: string): { text: string; lossy: boolean } {
  const text = new TextDecoder(label, { fatal: false }).decode(bytes);
  return { text, lossy: text.includes('�') };
}

/** RFC 2047 encoded words over a header value read as latin1 bytes (8-bit values read as UTF-8). */
function decodeHeaderValue(rawLatin1: string, gaps: Set<EmailGap>): string {
  const base = /[\x80-\xff]/.test(rawLatin1) ? decodeBytes(bytesOfLatin1(rawLatin1), 'utf-8').text : rawLatin1;
  const joined = base.replace(/(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)/g, '$1');
  const decoded = joined.replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (word, charset: string, enc: string, data: string) => {
    const label = decoderLabel(charset.split('*')[0]!);
    if (!label) { gaps.add('email_header_charset_unsupported'); return word; }
    let bytes: Uint8Array;
    if (enc.toLowerCase() === 'b') {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) { gaps.add('email_header_charset_unsupported'); return word; }
      bytes = Uint8Array.from(Buffer.from(data, 'base64'));
    } else {
      bytes = bytesOfLatin1(data.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))));
    }
    const out = decodeBytes(bytes, label);
    if (out.lossy) gaps.add('email_decoding_lossy');
    return out.text;
  });
  // Header injection: no controls, line breaks or runs of blanks reach the evidence page.
  return decoded.replace(UNSAFE_CONTROLS_RE, ' ').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

const MAX_HEADER_PARAM_CHARS = 16_384;
const MAX_HEADER_PARAM_COUNT = 32;

function headerParams(value: string): { main: string; params: Record<string, string> } {
  const bounded = value.length > MAX_HEADER_PARAM_CHARS ? value.slice(0, MAX_HEADER_PARAM_CHARS) : value;
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of bounded) {
    if (ch === '"') quoted = !quoted;
    if (ch === ';' && !quoted) {
      parts.push(cur);
      cur = '';
      if (parts.length > MAX_HEADER_PARAM_COUNT) break;
      continue;
    }
    cur += ch;
  }
  if (parts.length <= MAX_HEADER_PARAM_COUNT) {
    parts.push(cur);
  }
  const params: Record<string, string> = {};
  for (const p of parts.slice(1, MAX_HEADER_PARAM_COUNT + 1)) {
    const eq = p.indexOf('=');
    if (eq <= 0) continue;
    const rawKey = p.slice(0, eq).trim();
    if (!rawKey || /\s/.test(rawKey)) continue;
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
    params[rawKey.toLowerCase()] = v;
  }
  return { main: (parts[0] ?? '').trim().toLowerCase(), params };
}

function transferDecode(body: string, encoding: string | null): Uint8Array | 'unsupported' | 'invalid' {
  const enc = (encoding ?? '7bit').trim().toLowerCase();
  if (enc === '7bit' || enc === '8bit' || enc === 'binary') return bytesOfLatin1(body);
  if (enc === 'base64') {
    const compact = body.replace(/[\r\n\t ]/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) return 'invalid';
    return Uint8Array.from(Buffer.from(compact, 'base64'));
  }
  if (enc === 'quoted-printable') {
    if (/=(?![0-9A-Fa-f]{2}|\r?\n)/.test(body)) return 'invalid';
    const s = body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
    return bytesOfLatin1(s);
  }
  return 'unsupported';
}

type Node = {
  path: string;
  contentType: string;
  params: Record<string, string>;
  transferEncoding: string | null;
  disposition: string | null;
  filename: string | null;
  bodyRange: [number, number];
  children: Node[];
  role: PartRole;
  decoded: Uint8Array | null;
};

type Ctx = { raw: string; parts: number; gaps: Set<EmailGap> };

function parseEntity(ctx: Ctx, start: number, end: number, path: string, depth: number, outer: boolean): {
  node: Node; fields: EmailHeaderField[]; headerRange: [number, number];
} {
  ctx.parts += 1;
  if (ctx.parts > EML_LIMITS.maxParts) throw new Reject('email_parts_exceeded');
  const { headerEnd, bodyStart } = splitHeaderBlock(ctx.raw, start, end);
  if (headerEnd - start > EML_LIMITS.maxHeaderBytes) throw new Reject('email_header_size_exceeded');
  const fields = parseHeaderFields(ctx.raw.slice(start, headerEnd));
  if (fields === null || (outer && fields.length === 0)) throw new Reject('email_header_malformed');
  const get = (name: string) => fields.find((f) => f.name === name)?.value ?? null;
  const ct = headerParams(get('content-type') ?? 'text/plain');
  const cd = get('content-disposition') ? headerParams(get('content-disposition')!) : null;
  const rawName = cd?.params.filename ?? ct.params.name ?? null;
  const node: Node = {
    path, contentType: ct.main || 'text/plain', params: ct.params,
    transferEncoding: get('content-transfer-encoding')?.trim().toLowerCase() ?? null,
    disposition: cd?.main ?? null,
    filename: rawName === null ? null : decodeHeaderValue(rawName, ctx.gaps),
    bodyRange: [Math.min(bodyStart, end), end], children: [], role: 'inline', decoded: null,
  };
  if (node.contentType.startsWith('multipart/')) {
    if (depth >= EML_LIMITS.maxMultipartDepth) throw new Reject('email_depth_exceeded');
    const boundary = ct.params.boundary;
    if (!boundary) throw new Reject('email_multipart_boundary_missing');
    node.role = 'container';
    const delim = `--${boundary}`;
    const marks: Array<{ lineStart: number; contentStart: number; close: boolean }> = [];
    let pos = node.bodyRange[0];
    while (pos < end) {
      const nl = ctx.raw.indexOf('\n', pos);
      const lineEnd = nl === -1 || nl >= end ? end : nl;
      const line = ctx.raw.slice(pos, lineEnd).replace(/\r$/, '');
      if (line.startsWith(delim)) {
        const rest = line.slice(delim.length);
        if (/^--[ \t]*$/.test(rest)) { marks.push({ lineStart: pos, contentStart: lineEnd + 1, close: true }); break; }
        if (/^[ \t]*$/.test(rest)) marks.push({ lineStart: pos, contentStart: Math.min(lineEnd + 1, end), close: false });
      }
      pos = lineEnd + 1;
    }
    if (marks.length === 0 || marks[0]!.close) throw new Reject('email_multipart_boundary_missing');
    if (!marks[marks.length - 1]!.close) {
      ctx.gaps.add('email_multipart_unterminated');
      marks.push({ lineStart: end, contentStart: end, close: true });
    }
    for (let i = 0; i < marks.length - 1; i += 1) {
      const cStart = marks[i]!.contentStart;
      // The line break before the next delimiter belongs to the delimiter.
      let cEnd = marks[i + 1]!.lineStart;
      if (ctx.raw[cEnd - 1] === '\n') cEnd -= 1;
      if (ctx.raw[cEnd - 1] === '\r') cEnd -= 1;
      const child = parseEntity(ctx, cStart, Math.max(cStart, cEnd), `${path === '' ? '' : `${path}.`}${i + 1}`, depth + 1, false);
      node.children.push(child.node);
    }
    return { node, fields, headerRange: [start, headerEnd] };
  }
  const decoded = transferDecode(ctx.raw.slice(node.bodyRange[0], node.bodyRange[1]), node.transferEncoding);
  if (decoded === 'unsupported') ctx.gaps.add('email_transfer_encoding_unsupported');
  else if (decoded === 'invalid') ctx.gaps.add('email_transfer_encoding_invalid');
  else node.decoded = decoded;
  return { node, fields, headerRange: [start, headerEnd] };
}

function isAttachment(node: Node): boolean {
  return node.disposition === 'attachment' || (node.filename !== null && !node.contentType.startsWith('text/'));
}

/** Body leaves in reading order; one per multipart/alternative. Marks every node's role. */
function selectBodies(node: Node, ctx: Ctx, out: Node[], attachments: Node[]): void {
  if (node.contentType === 'multipart/alternative') {
    const plain = node.children.find((c) => c.contentType === 'text/plain' && !isAttachment(c) && c.decoded !== null);
    const nested = node.children.find((c) => c.contentType.startsWith('multipart/'));
    const html = node.children.find((c) => c.contentType === 'text/html' && !isAttachment(c) && c.decoded !== null);
    const chosen = plain ?? nested ?? html ?? null;
    for (const c of node.children) {
      if (c === chosen) {
        if (c.contentType.startsWith('multipart/')) selectBodies(c, ctx, out, attachments);
        else { c.role = c.contentType === 'text/html' ? 'body_html' : 'body_text'; out.push(c); }
      } else if (c.contentType.startsWith('multipart/')) {
        c.role = 'body_alternative_unused';
      } else {
        c.role = 'body_alternative_unused';
      }
    }
    return;
  }
  if (node.contentType.startsWith('multipart/')) {
    for (const c of node.children) selectBodies(c, ctx, out, attachments);
    return;
  }
  if (node.contentType === 'message/rfc822') {
    node.role = 'embedded_message';
    ctx.gaps.add('email_embedded_message_not_extracted');
    attachments.push(node);
    return;
  }
  if (!isAttachment(node) && (node.contentType === 'text/plain' || node.contentType === 'text/html') && node.decoded !== null) {
    node.role = node.contentType === 'text/html' ? 'body_html' : 'body_text';
    out.push(node);
    return;
  }
  node.role = 'attachment';
  attachments.push(node);
}

/** CRLF/CR -> LF, then unsafe controls removed; returns the transforms actually applied. */
function normalizeBodyText(text: string, gaps: Set<EmailGap>): { text: string; transforms: string[] } {
  const transforms: string[] = [];
  let out = text;
  if (/\r/.test(out)) { out = out.replace(/\r\n?/g, '\n'); transforms.push('crlf_to_lf'); }
  if (HAS_UNSAFE_CONTROL_RE.test(out)) {
    out = out.replace(UNSAFE_CONTROLS_RE, '');
    transforms.push('unsafe_controls_removed');
    gaps.add('email_unsafe_controls_removed');
  }
  if (BIDI_CONTROLS_RE.test(out)) gaps.add('email_bidi_controls_present');
  return { text: out, transforms };
}

// ---------------------------------------------------------------- timestamps

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};
/** Closed table: an abbreviation not listed here is unresolved, never guessed. */
const ZONE_ABBREVIATIONS: Record<string, number> = {
  UT: 0, UTC: 0, GMT: 0, Z: 0, EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420,
};

export function parseEmailTimestamp(raw: string): EmailTimestamp {
  if (raw.length > 256) {
    return Object.freeze({ raw: raw.slice(0, 256), utc: null, tz: 'unresolved' });
  }
  const s = raw.replace(/[ \u00a0\u202f\u2009]/g, ' ').replace(/\s+/g, ' ').trim();
  const zoneRe = '(?:\\s*([+-]\\d{4}|[A-Z]{1,4}))?(?:\\s*\\([^)]*\\))?';
  const time = '(\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*(AM|PM|am|pm)?';
  const dayFirst = new RegExp(`^(?:[A-Za-z]+,\\s*)?(\\d{1,2})\\s+([A-Za-z]+)\\.?,?\\s+(\\d{4}),?\\s+(?:at\\s+)?${time}${zoneRe}$`);
  const monthFirst = new RegExp(`^(?:[A-Za-z]+,\\s*)?([A-Za-z]+)\\.?\\s+(\\d{1,2}),?\\s+(\\d{4}),?\\s+(?:at\\s+)?${time}${zoneRe}$`);
  let y = 0; let mo = 0; let d = 0; let h = 0; let mi = 0; let se = 0; let ampm: string | undefined; let zone: string | undefined;
  let m = dayFirst.exec(s);
  if (m) {
    d = Number(m[1]); mo = MONTHS[m[2]!.toLowerCase()] ?? 0; y = Number(m[3]);
    h = Number(m[4]); mi = Number(m[5]); se = Number(m[6] ?? 0); ampm = m[7]; zone = m[8];
  } else if ((m = monthFirst.exec(s))) {
    mo = MONTHS[m[1]!.toLowerCase()] ?? 0; d = Number(m[2]); y = Number(m[3]);
    h = Number(m[4]); mi = Number(m[5]); se = Number(m[6] ?? 0); ampm = m[7]; zone = m[8];
  } else {
    return Object.freeze({ raw, utc: null, tz: 'unresolved' });
  }
  if (ampm) {
    if (h < 1 || h > 12) return Object.freeze({ raw, utc: null, tz: 'unresolved' });
    h = (h % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  }
  const valid = mo >= 1 && d >= 1 && d <= 31 && h <= 23 && mi <= 59 && se <= 60
    && new Date(Date.UTC(y, mo - 1, d)).getUTCDate() === d;
  if (!valid || !zone) return Object.freeze({ raw, utc: null, tz: 'unresolved' });
  let offset: number | null = null;
  let tz: EmailTimestamp['tz'] = 'resolved';
  if (/^[+-]\d{4}$/.test(zone)) {
    const sign = zone[0] === '-' ? -1 : 1;
    offset = sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5)));
  } else if (zone in ZONE_ABBREVIATIONS) {
    offset = ZONE_ABBREVIATIONS[zone]!;
    tz = zone === 'UT' || zone === 'UTC' || zone === 'GMT' || zone === 'Z' ? 'resolved' : 'abbreviation';
  }
  if (offset === null) return Object.freeze({ raw, utc: null, tz: 'unresolved' });
  const utc = new Date(Date.UTC(y, mo - 1, d, h, mi, se) - offset * 60_000).toISOString().replace('.000Z', 'Z');
  return Object.freeze({ raw, utc, tz });
}

// ---------------------------------------------------------------- segments

const CLAIMED_DOMAIN_RE = /@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,63})(?![A-Za-z0-9.-])/;

export function extractClaimedDomain(value: string | null): string | null {
  if (!value) return null;
  const bounded = value.length > 1024 ? value.slice(0, 1024) : value;
  const m = CLAIMED_DOMAIN_RE.exec(bounded);
  return m ? m[1]!.toLowerCase() : null;
}

const domainOf = extractClaimedDomain;

function claimedHeaders(text: string, from: number, end: number): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.slice(from, Math.min(end, from + 4096)).split('\n');
  let seen = 0;
  for (const line of lines.slice(0, 14)) {
    const trimmed = line.trim();
    const colon = trimmed.indexOf(':');
    if (colon > 0) {
      const key = trimmed.slice(0, colon);
      if (/^(?:From|Sent|Date|To|Cc|CC|Subject)$/.test(key)) {
        out[key.toLowerCase()] = trimmed.slice(colon + 1).trim();
        seen += 1;
        continue;
      }
    }
    if (trimmed === '' && seen > 0) break;
  }
  return out;
}

function findSegments(text: string, bodyStart: number, bodyEnd: number, gaps?: Set<EmailGap>): EmailThreadSegmentV1[] {
  const body = text.slice(bodyStart, bodyEnd);
  const found: Array<{ start: number; headerFrom: number; rule: EmailThreadSegmentV1['marker_rule']; onWrote?: RegExpExecArray }> = [];
  // outlook_forward@1: a "From:" line directly followed by a "Sent:" line, with an underscore or
  // "Original Message" separator line right above it when present.
  for (const m of body.matchAll(/^From:[^\n]*\nSent:[^\n]*$/gm)) {
    const lineStart = m.index!;
    const prevEnd = lineStart > 0 && body.charCodeAt(lineStart - 1) === 10 ? lineStart - 1 : lineStart;
    const prevLineStart = prevEnd > 0 ? body.lastIndexOf('\n', prevEnd - 1) + 1 : 0;
    const prevLine = body.slice(prevLineStart, prevEnd);
    const start = prevLine.length <= 256 && /^(_{8,}|-{3,}\s*Original Message\s*-{3,})\s*$/.test(prevLine)
      ? prevLineStart
      : lineStart;
    found.push({ start: bodyStart + start, headerFrom: bodyStart + lineStart, rule: 'outlook_forward@1' });
  }
  // apple_forwarded@1: Apple/iOS "Begin forwarded message:" or a "Forwarded message" rule line.
  for (const m of body.matchAll(/^(?:Begin forwarded message:|-{5,}\s*Forwarded message\s*-{5,})[ \t]*$/gm)) {
    found.push({ start: bodyStart + m.index!, headerFrom: bodyStart + m.index! + m[0].length, rule: 'apple_forwarded@1' });
  }
  // on_wrote@1: "On <date>, <sender> wrote:" (the line may wrap once).
  for (const m of body.matchAll(/^On ([^\n]{4,200}?(?:\n[^\n]{1,200}?)?) wrote:[ \t]*$/gm)) {
    found.push({ start: bodyStart + m.index!, headerFrom: bodyStart + m.index!, rule: 'on_wrote@1', onWrote: m });
  }
  found.sort((a, b) => a.start - b.start);
  const capped = found.length > EML_LIMITS.maxThreadSegments
    ? (() => {
        gaps?.add('email_segments_truncated');
        return found.slice(0, EML_LIMITS.maxThreadSegments);
      })()
    : found;
  return capped.map((f, i) => {
    const end = i + 1 < capped.length ? capped[i + 1]!.start : bodyEnd;
    let claimed: EmailThreadSegmentV1['claimed'];
    if (f.rule === 'on_wrote@1') {
      const line = f.onWrote![1]!.replace(/\n/g, ' ');
      const split = /^(.*?(?:\d{1,2}:\d{2}(?::\d{2})?[\s  ]*(?:AM|PM|am|pm)?(?:\s+[A-Z]{2,4})?)),\s*(.+)$/.exec(line);
      const from = split ? split[2]!.trim() : null;
      claimed = { from, from_domain: domainOf(from), to: null, cc: null, subject: null,
        date: split ? parseEmailTimestamp(split[1]!.trim()) : null };
    } else {
      const h = claimedHeaders(text, f.headerFrom, end);
      const from = h.from ?? null;
      const dateRaw = h.sent ?? h.date ?? null;
      claimed = { from, from_domain: domainOf(from), to: h.to ?? null, cc: h.cc ?? null, subject: h.subject ?? null,
        date: dateRaw ? parseEmailTimestamp(dateRaw) : null };
    }
    return Object.freeze({
      segment_id: `seg-${i + 1}`, depth: i + 1, marker_rule: f.rule,
      page_range: [f.start, end] as const, claimed: Object.freeze(claimed), authority: 'claimed_in_body' as const,
    });
  });
}

// ---------------------------------------------------------------- entry point

export function isEmailDocument(fileName: string, mimeType: string | null): boolean {
  return /\.eml$/i.test(fileName) || (mimeType ?? '').toLowerCase() === 'message/rfc822';
}

export function parseEmlMessage(input: ArrayBuffer | Uint8Array): EmlParseResult {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const source_sha256 = sha256(bytes);
  const reject = (reason: EmailRejectionReason) => Object.freeze({ status: 'rejected' as const, reason, source_sha256, bytes: bytes.byteLength });
  if (bytes.byteLength > EML_LIMITS.maxBytes) return reject('email_size_exceeded');
  const raw = Buffer.from(bytes).toString('latin1');
  const ctx: Ctx = { raw, parts: 0, gaps: new Set() };
  let root: ReturnType<typeof parseEntity>;
  try {
    root = parseEntity(ctx, 0, raw.length, '', 0, true);
  } catch (error) {
    if (error instanceof Reject) return reject(error.reason);
    throw error;
  }
  const outer = (name: string) => root.fields.find((f) => f.name === name)?.value ?? null;
  const decodedOuter = (name: string) => { const v = outer(name); return v === null ? null : decodeHeaderValue(v, ctx.gaps); };

  const bodies: Node[] = [];
  const attachmentNodes: Node[] = [];
  selectBodies(root.node, ctx, bodies, attachmentNodes);
  if (root.node.contentType.startsWith('multipart/')) root.node.role = 'container';
  if (bodies.length === 0) return reject('email_body_missing');

  // Header preamble from the parsed outer headers, then each selected body.
  const rendered: EmailRenderedRangeV1[] = [];
  let text = '';
  for (const [label, key] of [['From', 'from'], ['To', 'to'], ['Cc', 'cc'], ['Date', 'date'], ['Subject', 'subject']] as const) {
    const value = decodedOuter(key);
    if (value === null || value === '') continue;
    text += `${label}: `;
    rendered.push({ kind: 'header_preamble', header: key, page_range: [text.length, text.length + value.length], offset_basis: 'decoded_header_value' });
    text += `${value}\n`;
  }
  text += '\n';
  const bodyStart = text.length;
  for (const [i, node] of bodies.entries()) {
    const label = decoderLabel(node.params.charset ?? null);
    if (!label) { ctx.gaps.add('email_charset_unsupported'); continue; }
    const decoded = decodeBytes(node.decoded!, label);
    if (decoded.lossy) ctx.gaps.add('email_decoding_lossy');
    let partText = decoded.text;
    const transforms: string[] = [];
    if (node.contentType === 'text/html') {
      if (partText.length > EML_LIMITS.maxHtmlChars) {
        partText = partText.slice(0, EML_LIMITS.maxHtmlChars);
        ctx.gaps.add('email_text_truncated');
      }
      partText = htmlToEmailText(partText);
      transforms.push('html_to_text@1');
      ctx.gaps.add('email_html_derived_text');
    }
    const normalized = normalizeBodyText(partText, ctx.gaps);
    transforms.push(...normalized.transforms);
    if (i > 0 && text.length > bodyStart) text += '\n\n';
    rendered.push({ kind: 'body', part_path: node.path || '1', page_range: [text.length, text.length + normalized.text.length],
      part_char_range: [0, normalized.text.length], offset_basis: 'normalized_part_text', transforms });
    text += normalized.text;
  }
  if (text.length - bodyStart === 0) return reject('email_body_missing');
  if (text.length > EML_LIMITS.maxTextChars) {
    text = text.slice(0, EML_LIMITS.maxTextChars);
    ctx.gaps.add('email_text_truncated');
  }

  const attachments: EmailAttachmentV1[] = attachmentNodes.map((n) => Object.freeze({
    part_path: n.path || '1', filename: n.filename, declared_type: n.contentType,
    decoded_sha256: n.decoded ? sha256(n.decoded) : null, bytes: n.decoded ? n.decoded.byteLength : null,
    disposition: UNSUPPORTED_ATTACHMENT_RE.test(n.contentType) ? 'unsupported_type' as const : 'inventoried' as const,
  }));
  if (attachments.some((a) => a.declared_type !== 'message/rfc822')) ctx.gaps.add('email_attachments_not_extracted');

  const parts: EmailPartV1[] = [];
  const walk = (n: Node) => {
    parts.push(Object.freeze({
      part_path: n.path || '1', content_type: n.contentType, charset: n.params.charset ?? null,
      transfer_encoding: n.transferEncoding, disposition: n.disposition, filename: n.filename,
      raw_range: [n.bodyRange[0], n.bodyRange[1]] as const,
      decoded_sha256: n.decoded ? sha256(n.decoded) : null, decoded_bytes: n.decoded ? n.decoded.byteLength : null,
      role: n.role,
    }));
    n.children.forEach(walk);
  };
  walk(root.node);

  const bodyEnd = Math.min(text.length, rendered.filter((r) => r.kind === 'body').reduce((e, r) => Math.max(e, r.page_range[1]), bodyStart));
  const segments = findSegments(text, bodyStart, bodyEnd, ctx.gaps);
  const date = decodedOuter('date');
  const outerDate = date ? parseEmailTimestamp(date) : null;
  const allResolved = [outerDate, ...segments.map((s) => s.claimed.date)].every((t) => t !== null && t.utc !== null);
  const ids = (v: string | null) => (v ?? '').match(/<[^<>\s]+>/g) ?? [];

  const gaps = [...ctx.gaps].sort();
  const layer: EmailMessageLayerV1 = Object.freeze({
    schema_version: 1, source_sha256,
    parser: Object.freeze({ name: EMAIL_PARSER, rules: [...EMAIL_SEGMENT_RULES] }),
    headers: Object.freeze({
      message_id: ids(decodedOuter('message-id'))[0] ?? null,
      in_reply_to: ids(decodedOuter('in-reply-to'))[0] ?? null,
      references: ids(decodedOuter('references')),
      from: decodedOuter('from'), to: decodedOuter('to'), cc: decodedOuter('cc'), subject: decodedOuter('subject'),
      date: outerDate, raw_header_range: root.headerRange, authority: 'file_header', authenticated: false,
    }),
    parts, rendered_map: rendered,
    root_segment: Object.freeze({ page_range: [bodyStart, segments[0]?.page_range[0] ?? bodyEnd] as const, authority: 'file_header' as const }),
    thread_segments: segments,
    chronology: allResolved ? 'resolved' : 'structural_only',
    attachments,
  });
  return Object.freeze({
    status: 'parsed', source_sha256, bytes: bytes.byteLength, text, characters: [...text].length,
    complete: gaps.length === 0, gaps, layer,
  });
}
