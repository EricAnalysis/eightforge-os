/**
 * Deterministic HTML -> text for email bodies (`html_to_text@1`), used only when
 * a message has no text/plain alternative. Nothing is executed, rendered or
 * fetched: the markup is read as a string. Script, style, head, title, comments
 * and CDATA are dropped with their content; block ends become line breaks;
 * every other tag is removed; a closed set of character references is decoded
 * (anything else stays literal). The output can still contain "<" as text
 * (for example a decoded "&lt;"), never a tag token.
 */

const DROPPED_ELEMENTS_RE = /<(script|style|head|title|noscript|template|svg|object|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const UNCLOSED_DROPPED_RE = /<(script|style|head|title|noscript|template|svg|object|iframe)\b[\s\S]*$/i;
const COMMENT_RE = /<!--[\s\S]*?(?:-->|$)/g;
const CDATA_RE = /<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g;
const DECLARATION_RE = /<![^>]*>|<\?[^>]*>/g;
const BLOCK_BREAK_RE = /<\s*(br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table|\/blockquote|hr|\/pre|\/ul|\/ol)\b[^>]*>/gi;
const CELL_BREAK_RE = /<\s*\/t[dh]\s*>/gi;
const TAG_RE = /<\/?[A-Za-z][^>]*>/g;

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', copy: '©', reg: '®',
};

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
  let s = html
    .replace(COMMENT_RE, '')
    .replace(CDATA_RE, '')
    .replace(DROPPED_ELEMENTS_RE, '')
    .replace(UNCLOSED_DROPPED_RE, '')
    .replace(DECLARATION_RE, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(BLOCK_BREAK_RE, '\n')
    .replace(CELL_BREAK_RE, '\t')
    .replace(TAG_RE, '');
  // A "<" that does not open a tag stays; a dangling partial tag at the end is removed.
  s = s.replace(/<\/?[A-Za-z][^>]*$/, '');
  s = decodeEntities(s);
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
