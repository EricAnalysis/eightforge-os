/**
 * Deterministic HTML -> text for email bodies (`html_to_text@1`), used only when
 * a message has no text/plain alternative. Nothing is executed, rendered or
 * fetched: the markup is read as a string in a single linear-time pass. Script,
 * style, head, title, comments and CDATA are dropped with their content; block
 * ends become line breaks; every other tag is removed; a closed set of
 * character references is decoded (anything else stays literal). The output can
 * still contain "<" as text (for example a decoded "&lt;"), never a tag token.
 */

export const MAX_EMAIL_HTML_INPUT_CHARS = 1_000_000;

const DROPPED_TAGS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'head',
  'title',
  'noscript',
  'template',
  'svg',
  'object',
  'iframe',
]);

const BLOCK_OPEN_BREAK_TAGS: ReadonlySet<string> = new Set(['br', 'hr']);

const BLOCK_CLOSE_BREAK_TAGS: ReadonlySet<string> = new Set([
  'p',
  'div',
  'tr',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'blockquote',
  'pre',
  'ul',
  'ol',
]);

const CELL_CLOSE_TAGS: ReadonlySet<string> = new Set(['td', 'th']);

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', copy: '©', reg: '®',
};

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiAlnum(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57);
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

/**
 * Finds the end index (exclusive, right after '>') of the matching `</tag>`
 * closing tag in `input` starting at `from`, or -1 if unclosed. Monotonically
 * advances through `</` occurrences so repeated unclosed opening tags never
 * cause quadratic rescanning.
 */
function findDroppedElementCloseEnd(input: string, tag: string, from: number): number {
  const n = input.length;
  const tagLen = tag.length;
  let searchFrom = from;
  while (searchFrom < n) {
    const closeStart = input.indexOf('</', searchFrom);
    if (closeStart === -1) return -1;
    const nameStart = closeStart + 2;
    const nameEnd = nameStart + tagLen;
    if (nameEnd < n && input.slice(nameStart, nameEnd).toLowerCase() === tag) {
      let cursor = nameEnd;
      while (cursor < n && isAsciiWhitespace(input.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor < n && input.charCodeAt(cursor) === 62 /* > */) {
        return cursor + 1;
      }
    }
    searchFrom = nameStart;
  }
  return -1;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[A-Za-z]{2,8});/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      // No controls and no surrogates/out-of-range code points from a reference.
      if (!Number.isFinite(code) || code < 0x20 || (code >= 0x7f && code < 0xa0) || (code >= 0xd800 && code <= 0xdfff)
        || code > 0x10ffff) return whole;
      return String.fromCodePoint(code);
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

export function htmlToEmailText(html: string): string {
  const input = html.length > MAX_EMAIL_HTML_INPUT_CHARS ? html.slice(0, MAX_EMAIL_HTML_INPUT_CHARS) : html;
  const n = input.length;
  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < n) {
    const lt = input.indexOf('<', cursor);
    if (lt === -1) {
      chunks.push(input.slice(cursor).replace(/[\r\n]+/g, ' '));
      break;
    }
    if (lt > cursor) {
      chunks.push(input.slice(cursor, lt).replace(/[\r\n]+/g, ' '));
    }

    if (input.startsWith('<!--', lt)) {
      const endComment = input.indexOf('-->', lt + 4);
      if (endComment === -1) break;
      cursor = endComment + 3;
      continue;
    }

    if (lt + 9 <= n && input.slice(lt, lt + 9).toUpperCase() === '<![CDATA[') {
      const endCdata = input.indexOf(']]>', lt + 9);
      if (endCdata === -1) break;
      cursor = endCdata + 3;
      continue;
    }

    const nextCode = lt + 1 < n ? input.charCodeAt(lt + 1) : -1;
    if (nextCode === 33 /* ! */ || nextCode === 63 /* ? */) {
      const gt = input.indexOf('>', lt + 2);
      if (gt === -1) {
        chunks.push('<');
        cursor = lt + 1;
      } else {
        cursor = gt + 1;
      }
      continue;
    }

    // Parse optional leading whitespace, optional '/', and tag name.
    let p = lt + 1;
    let hadLeadingSpace = false;
    while (p < n && isAsciiWhitespace(input.charCodeAt(p))) {
      hadLeadingSpace = true;
      p += 1;
    }
    let closing = false;
    if (p < n && input.charCodeAt(p) === 47 /* / */) {
      closing = true;
      p += 1;
    }
    if (p >= n || !isAsciiLetter(input.charCodeAt(p))) {
      chunks.push('<');
      cursor = lt + 1;
      continue;
    }

    const nameStart = p;
    while (p < n && isAsciiAlnum(input.charCodeAt(p))) {
      p += 1;
    }
    const tag = input.slice(nameStart, p).toLowerCase();
    const boundaryAfterName = p >= n || !isAsciiAlnum(input.charCodeAt(p)) && input.charCodeAt(p) !== 95;

    if (!closing && !hadLeadingSpace && boundaryAfterName && DROPPED_TAGS.has(tag)) {
      const openGt = input.indexOf('>', p);
      if (openGt === -1) break;
      const closeEnd = findDroppedElementCloseEnd(input, tag, openGt + 1);
      if (closeEnd === -1) break;
      cursor = closeEnd;
      continue;
    }

    const gt = input.indexOf('>', p);
    if (gt === -1) {
      // A dangling partial tag `<tag...` or `</tag...` at the end is dropped.
      if (!hadLeadingSpace) break;
      chunks.push('<');
      cursor = lt + 1;
      continue;
    }

    if (!closing && BLOCK_OPEN_BREAK_TAGS.has(tag)) {
      chunks.push('\n');
    } else if (closing && BLOCK_CLOSE_BREAK_TAGS.has(tag)) {
      chunks.push('\n');
    } else if (closing && CELL_CLOSE_TAGS.has(tag)) {
      chunks.push('\t');
    } else if (hadLeadingSpace) {
      // `< span>` with leading whitespace was not matched by TAG_RE in the
      // original grammar unless it was a block/cell break; keep literal '<'.
      chunks.push('<');
      cursor = lt + 1;
      continue;
    }

    cursor = gt + 1;
  }

  const decoded = decodeEntities(chunks.join(''));
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
