import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'vitest';

import { EML_LIMITS, isEmailDocument, parseEmailTimestamp, parseEmlMessage } from './emlMessage';
import { htmlToEmailText } from './emailHtmlText';
import { buildEmailObservations } from './emailObservations';

// Synthetic fixtures only (no real correspondence in git). Built with explicit
// CRLF so their bytes do not depend on checkout line-ending settings.
const crlf = (lines: string[]) => lines.join('\r\n');
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
const enc = (s: string) => new TextEncoder().encode(s);
const latin1 = (s: string) => Uint8Array.from(Buffer.from(s, 'latin1'));

function parsed(bytes: Uint8Array) {
  const r = parseEmlMessage(bytes);
  assert.equal(r.status, 'parsed', r.status === 'rejected' ? r.reason : '');
  return r as Extract<ReturnType<typeof parseEmlMessage>, { status: 'parsed' }>;
}

const HEAD = [
  'From: Pat Example <pat@contractor.example>',
  'To: Lee Sample <lee@city.example>',
  'Subject: Agreement update',
  'Date: Fri, 28 Aug 2026 16:13:46 +0000',
  'Message-ID: <m1@example.test>',
  'In-Reply-To: <m0@example.test>',
  'References: <a@example.test> <b@example.test> <m0@example.test>',
  'MIME-Version: 1.0',
];

function alternative(plain: string, html: string): Uint8Array {
  return enc(crlf([...HEAD,
    'Content-Type: multipart/alternative; boundary="b1"', '', 'preamble', '--b1',
    'Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: base64', '', b64(plain), '--b1',
    'Content-Type: text/html; charset="utf-8"', 'Content-Transfer-Encoding: base64', '', b64(html), '--b1--', '']));
}

describe('parseEmlMessage: structure and provenance', () => {
  it('reads multipart/alternative once (text/plain), keeps outer headers and byte ranges', () => {
    const bytes = alternative('Hello team,\r\nSee below.\r\n', '<p>Hello <b>team</b></p><script>alert(1)</script>');
    const r = parsed(bytes);
    assert.equal(r.source_sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(r.layer.parts.map((p) => [p.part_path, p.content_type, p.role]), [
      ['1', 'multipart/alternative', 'container'], ['1', 'text/plain', 'body_text'], ['2', 'text/html', 'body_alternative_unused']]);
    assert.ok(r.text.includes('Hello team,\nSee below.'));
    const body = r.text.slice(r.layer.root_segment.page_range[0]);
    assert.ok(!/<\/?[A-Za-z][^>]*>/.test(body) && !r.text.includes('alert'), 'no HTML alternative reaches the page');
    assert.equal(r.layer.headers.message_id, '<m1@example.test>');
    assert.equal(r.layer.headers.in_reply_to, '<m0@example.test>');
    assert.equal(r.layer.headers.references.length, 3);
    assert.deepEqual(r.layer.headers.date, { raw: 'Fri, 28 Aug 2026 16:13:46 +0000', utc: '2026-08-28T16:13:46Z', tz: 'resolved' });
    assert.equal(r.layer.headers.authority, 'file_header');
    assert.equal(r.layer.headers.authenticated, false);
    assert.equal(r.complete, true, r.gaps.join(','));
    // raw_header_range is the exact outer header block in the file.
    const [hs, he] = r.layer.headers.raw_header_range;
    assert.ok(Buffer.from(bytes.slice(hs, he)).toString('latin1').startsWith('From: Pat Example'));
  });

  it('every body range replays to the decoded bytes of its part (offset basis: normalized part text)', () => {
    const bytes = alternative('Line one\r\nLine two\r\n', '<p>x</p>');
    const r = parsed(bytes);
    for (const m of r.layer.rendered_map) {
      if (m.kind !== 'body') continue;
      assert.equal(m.offset_basis, 'normalized_part_text');
      const part = r.layer.parts.find((p) => p.part_path === m.part_path && p.role === 'body_text')!;
      const encoded = Buffer.from(bytes.slice(part.raw_range[0], part.raw_range[1])).toString('latin1');
      const decoded = Buffer.from(encoded.replace(/\s/g, ''), 'base64').toString('utf8');
      assert.equal(createHash('sha256').update(Buffer.from(decoded, 'utf8')).digest('hex'), part.decoded_sha256);
      const normalized = m.transforms.includes('crlf_to_lf') ? decoded.replace(/\r\n?/g, '\n') : decoded;
      assert.equal(r.text.slice(m.page_range[0], m.page_range[1]), normalized.slice(m.part_char_range[0], m.part_char_range[1]));
    }
    for (const m of r.layer.rendered_map) {
      if (m.kind === 'header_preamble') assert.equal(m.offset_basis, 'decoded_header_value');
    }
  });

  it('decodes quoted-printable windows-1252 bodies and RFC 2047 subjects', () => {
    const bytes = latin1(crlf(['From: a@x.example', 'Subject: =?iso-8859-1?Q?Caf=E9_update?= =?utf-8?B?4oCU?= ok',
      'Content-Type: text/plain; charset=windows-1252', 'Content-Transfer-Encoding: quoted-printable', '',
      'Price r=E9vis=E9 =96 see soft=', 'break here', '']));
    const r = parsed(bytes);
    assert.equal(r.layer.headers.subject, 'Café update— ok');
    assert.ok(r.text.includes('Price révisé – see softbreak here'));
  });

  it('derives text from an HTML-only body without executing or keeping markup', () => {
    const html = '<html><head><title>T</title><style>p{}</style></head><body><p>Total &amp; terms</p>'
      + '<script>evil()</script><!-- hidden --><img src="https://tracker.example/p.gif">Done&#33;</body></html>';
    const r = parsed(enc(crlf(['From: a@x.example', 'Content-Type: text/html; charset=utf-8', '', html, ''])));
    assert.ok(r.gaps.includes('email_html_derived_text'));
    assert.ok(r.text.includes('Total & terms'));
    assert.ok(r.text.includes('Done!'));
    assert.ok(!/evil|hidden|tracker|<[A-Za-z]/.test(r.text));
  });

  it('inventories attachments without extracting them', () => {
    const pdf = Buffer.from('%PDF-1.4 fake').toString('base64');
    const r = parsed(enc(crlf(['From: a@x.example', 'Content-Type: multipart/mixed; boundary=mx', '', '--mx',
      'Content-Type: text/plain', '', 'Body text', '--mx',
      'Content-Type: application/pdf; name="Amendment 1.pdf"', 'Content-Disposition: attachment; filename="Amendment 1.pdf"',
      'Content-Transfer-Encoding: base64', '', pdf, '--mx--', ''])));
    assert.equal(r.layer.attachments.length, 1);
    assert.deepEqual([r.layer.attachments[0]!.filename, r.layer.attachments[0]!.declared_type, r.layer.attachments[0]!.bytes,
      r.layer.attachments[0]!.disposition], ['Amendment 1.pdf', 'application/pdf', 13, 'inventoried']);
    assert.equal(r.layer.attachments[0]!.decoded_sha256, createHash('sha256').update(Buffer.from('%PDF-1.4 fake')).digest('hex'));
    assert.ok(!r.text.includes('%PDF'));
    assert.ok(r.gaps.includes('email_attachments_not_extracted'));
    assert.equal(r.complete, false);
  });

  it('records a nested message/rfc822 as an embedded message, not extracted', () => {
    const r = parsed(enc(crlf(['From: a@x.example', 'Content-Type: multipart/mixed; boundary=mx', '', '--mx',
      'Content-Type: text/plain', '', 'See attached message', '--mx', 'Content-Type: message/rfc822', '',
      'From: b@y.example', 'Subject: inner', '', 'Inner body', '--mx--', ''])));
    assert.ok(r.gaps.includes('email_embedded_message_not_extracted'));
    assert.ok(!r.text.includes('Inner body'));
    assert.equal(r.layer.attachments[0]!.declared_type, 'message/rfc822');
  });

  it('flags script-bearing or executable attachments as unsupported types', () => {
    const r = parsed(enc(crlf(['From: a@x.example', 'Content-Type: multipart/mixed; boundary=mx', '', '--mx',
      'Content-Type: text/plain', '', 'Body', '--mx', 'Content-Type: text/html; name=x.html', 'Content-Disposition: attachment; filename=x.html',
      '', '<script>1</script>', '--mx--', ''])));
    assert.equal(r.layer.attachments[0]!.disposition, 'unsupported_type');
    assert.ok(!r.text.includes('script'));
  });
});

describe('parseEmlMessage: fail-closed limits and malformed input', () => {
  it('rejects a declared boundary that never appears', () => {
    const r = parseEmlMessage(enc(crlf(['From: a@x.example', 'Content-Type: multipart/mixed; boundary=zz', '', 'no parts here', ''])));
    assert.deepEqual([r.status, r.status === 'rejected' && r.reason], ['rejected', 'email_multipart_boundary_missing']);
  });

  it('rejects a multipart without a boundary parameter', () => {
    const r = parseEmlMessage(enc(crlf(['From: a@x.example', 'Content-Type: multipart/mixed', '', 'x', ''])));
    assert.equal(r.status === 'rejected' && r.reason, 'email_multipart_boundary_missing');
  });

  it('keeps an unterminated multipart readable but incomplete', () => {
    const r = parsed(enc(crlf(['From: a@x.example', 'Content-Type: multipart/mixed; boundary=mx', '', '--mx',
      'Content-Type: text/plain', '', 'Body without close', ''])));
    assert.ok(r.gaps.includes('email_multipart_unterminated'));
    assert.equal(r.complete, false);
  });

  it('rejects a malformed outer header block', () => {
    const r = parseEmlMessage(enc(crlf(['this is not a header', 'From: a@x.example', '', 'body'])));
    assert.equal(r.status === 'rejected' && r.reason, 'email_header_malformed');
  });

  it('rejects oversized messages, oversized headers, too many parts and too deep nesting', () => {
    assert.equal((parseEmlMessage(new Uint8Array(EML_LIMITS.maxBytes + 1)) as { reason: string }).reason, 'email_size_exceeded');
    const bigHeader = enc(crlf(['From: a@x.example', `X-Pad: ${'a'.repeat(EML_LIMITS.maxHeaderBytes)}`, '', 'b']));
    assert.equal((parseEmlMessage(bigHeader) as { reason: string }).reason, 'email_header_size_exceeded');
    const many = ['From: a@x.example', 'Content-Type: multipart/mixed; boundary=mx', ''];
    for (let i = 0; i < EML_LIMITS.maxParts + 1; i += 1) many.push('--mx', 'Content-Type: text/plain', '', `p${i}`);
    many.push('--mx--', '');
    assert.equal((parseEmlMessage(enc(crlf(many))) as { reason: string }).reason, 'email_parts_exceeded');
    let nested = crlf(['Content-Type: text/plain', '', 'deep']);
    for (let d = 0; d <= EML_LIMITS.maxMultipartDepth; d += 1) {
      nested = crlf([`Content-Type: multipart/mixed; boundary=d${d}`, '', `--d${d}`, nested, `--d${d}--`]);
    }
    assert.equal((parseEmlMessage(enc(`From: a@x.example\r\n${nested}\r\n`)) as { reason: string }).reason, 'email_depth_exceeded');
  });

  it('withholds an unknown charset and an invalid transfer encoding (no body => rejected, never guessed)', () => {
    const unknown = parseEmlMessage(enc(crlf(['From: a@x.example', 'Content-Type: text/plain; charset=x-klingon', '', 'qapla', ''])));
    assert.equal(unknown.status === 'rejected' && unknown.reason, 'email_body_missing');
    const badB64 = parseEmlMessage(enc(crlf(['From: a@x.example', 'Content-Type: text/plain', 'Content-Transfer-Encoding: base64',
      '', '!!!not base64!!!', ''])));
    assert.equal(badB64.status === 'rejected' && badB64.reason, 'email_body_missing');
  });

  it('records lossy decoding, removed controls and bidi controls as gaps', () => {
    const r = parsed(latin1(crlf(['From: a@x.example', 'Content-Type: text/plain; charset=utf-8', '',
      'bad byte \xff here, bell \x07 and bidi ‮', ''])));
    for (const gap of ['email_decoding_lossy', 'email_unsafe_controls_removed']) assert.ok(r.gaps.includes(gap as never), gap);
    assert.ok(!r.text.includes('\x07'));
  });

  it('keeps a header-injection attempt out of the rendered header lines', () => {
    const r = parsed(enc(crlf(['From: a@x.example', 'Subject: =?utf-8?Q?Hello=0D=0AFrom:_ceo@city.example?=',
      'Content-Type: text/plain', '', 'Body', ''])));
    assert.equal(r.layer.headers.subject, 'Hello From: ceo@city.example');
    assert.equal(r.text.split('\n').filter((l) => l.startsWith('From:')).length, 1);
  });
});

describe('thread segments and timestamps', () => {
  const thread = [
    'Please see the forwarded email. He will work on getting something more formal.', '',
    '________________________________',
    'From: Sam Hauler <sam@hauler.example>', 'Sent: Friday, 28 August 2026 11:11:07', 'To: Pat <pat@pm.example>',
    'Subject: Fwd: Agreement Update', '', 'See below.', '',
    'Begin forwarded message:', '',
    'From: Sam Hauler <sam@hauler.example>', 'Date: August 12, 2026 at 1:05:16 PM CDT', 'To: Lee <lee@city.example>',
    'Subject: Re: Agreement Update', '',
    'We confirm receipt and mutually accept the amendment increasing the not-to-exceed amount in Section 3.1 to $1.5 million.', '',
    'On Aug 12, 2026, at 12:18 PM, Lee Sample <lee@city.example> wrote:', '',
    'The City will increase the not-to-exceed amount to $1.5 million in Section 3.1.',
    'Please confirm receipt and mutual acceptance of this amended amount so that we may have it documented.', '',
  ];

  it('segments outlook, apple and on-wrote markers as claimed-in-body, deepening in order', () => {
    const r = parsed(enc(crlf([...HEAD.filter((h) => !h.startsWith('MIME')), 'Content-Type: text/plain; charset=utf-8', '', ...thread])));
    assert.deepEqual(r.layer.thread_segments.map((s) => [s.depth, s.marker_rule, s.authority]), [
      [1, 'outlook_forward@1', 'claimed_in_body'], [2, 'apple_forwarded@1', 'claimed_in_body'], [3, 'on_wrote@1', 'claimed_in_body']]);
    assert.deepEqual(r.layer.thread_segments.map((s) => s.claimed.date?.tz), ['unresolved', 'abbreviation', 'unresolved']);
    assert.equal(r.layer.thread_segments[1]!.claimed.date?.utc, '2026-08-12T18:05:16Z');
    assert.deepEqual(r.layer.thread_segments.map((s) => s.claimed.from_domain), ['hauler.example', 'hauler.example', 'city.example']);
    assert.equal(r.layer.chronology, 'structural_only');
    // The forged-looking body "From:" lines never become message metadata.
    assert.equal(r.layer.headers.from, 'Pat Example <pat@contractor.example>');
  });

  it('builds one reviewable, non-canonical amendment observation with acceptance and a pending formal instrument', () => {
    const r = parsed(enc(crlf([...HEAD.filter((h) => !h.startsWith('MIME')), 'Content-Type: text/plain; charset=utf-8', '', ...thread])));
    const obs = buildEmailObservations(r.text, r.layer);
    const kinds = obs.signals.map((s) => [s.kind, s.segment.depth]);
    assert.deepEqual(kinds, [['formal_instrument_pending', 0], ['possible_amendment', 2], ['acceptance', 2],
      ['possible_amendment', 3], ['acceptance_request', 3]]);
    const o = obs.amendment_observations[0]!;
    assert.deepEqual(o.referenced_sections, ['3.1']);
    assert.ok(o.stated_amounts.every((a) => a.reading_status === 'scaled' && a.value === 1500000 && a.expression === '$1.5 million'));
    assert.equal(o.formal_instrument_pending, true);
    assert.deepEqual([o.authority, o.canonical, o.governing, o.operator_review_required],
      ['unconfirmed_correspondence', false, false, true]);
    for (const s of obs.signals) assert.equal(r.text.slice(s.page_range[0], s.page_range[1]), s.quote);
  });

  it('resolves only numeric offsets and the closed abbreviation table', () => {
    assert.deepEqual(parseEmailTimestamp('Tue, 1 Sep 2026 09:00:00 -0500'), { raw: 'Tue, 1 Sep 2026 09:00:00 -0500', utc: '2026-09-01T14:00:00Z', tz: 'resolved' });
    assert.equal(parseEmailTimestamp('Sep 1, 2026 at 9:00 AM EST').utc, '2026-09-01T14:00:00Z');
    assert.equal(parseEmailTimestamp('Sep 1, 2026 at 9:00 AM IST').tz, 'unresolved');
    assert.equal(parseEmailTimestamp('Sep 1, 2026 at 9:00 AM').utc, null);
    assert.equal(parseEmailTimestamp('February 30, 2026 at 9:00 AM CDT').utc, null);
    assert.equal(parseEmailTimestamp('next Tuesday').tz, 'unresolved');
  });

  it('distinguishes identical Message-IDs carried by different bytes', () => {
    const a = parsed(alternative('one', '<p>one</p>'));
    const b = parsed(alternative('two', '<p>two</p>'));
    assert.equal(a.layer.headers.message_id, b.layer.headers.message_id);
    assert.notEqual(a.source_sha256, b.source_sha256);
  });
});

describe('helpers', () => {
  it('recognises email documents by extension or MIME type only', () => {
    assert.equal(isEmailDocument('Fw_ Update.eml', 'text/plain'), true);
    assert.equal(isEmailDocument('x.bin', 'message/rfc822'), true);
    assert.equal(isEmailDocument('contract.pdf', 'application/pdf'), false);
  });

  it('html_to_text drops unclosed scripts and keeps literal less-than signs as text', () => {
    assert.equal(htmlToEmailText('a &lt; b<br>c<script>never'), 'a < b\nc');
  });

  it('processes adversarial unclosed HTML tags, long whitespace MIME parameters, and deep forwarded threads in linear time', () => {
    const startHtml = performance.now();
    const unclosedHtml = `<p>Visible</p>${'<script type="text/javascript">var x = 1;'.repeat(10_000)}`;
    assert.equal(htmlToEmailText(unclosedHtml), 'Visible');
    assert.ok(performance.now() - startHtml < 250, 'unclosed dropped HTML tags must scan linearly');

    const startMime = performance.now();
    const adversarialParam = `Content-Type: text/plain; ${' '.repeat(12_000)}broken_param_without_equals; charset="utf-8"`;
    const adversarialFrom = `From: user@${'sub.'.repeat(2_000)}1`;
    const mimeRes = parsed(enc(crlf([adversarialFrom, adversarialParam, '', 'Plain body', ''])));
    assert.ok(mimeRes.text.includes('Plain body'));
    assert.ok(performance.now() - startMime < 250, 'MIME header parameter and domain parsing must run linearly');

    const startThread = performance.now();
    const manySegments: string[] = ['Top note: working on a formal amendment.'];
    for (let idx = 0; idx < 300; idx += 1) {
      manySegments.push(
        '',
        'Begin forwarded message:',
        `From: Sender ${idx} <s${idx}@party${idx}.example>`,
        'Date: August 12, 2026 at 1:05:16 PM CDT',
        '',
        `We propose to increase the not-to-exceed amount in Section 3.1 to $1.5 million (step ${idx}).`,
      );
    }
    const threadRes = parsed(enc(crlf(['From: top@outer.example', 'Content-Type: text/plain; charset=utf-8', '', ...manySegments])));
    assert.equal(threadRes.layer.thread_segments.length, EML_LIMITS.maxThreadSegments);
    assert.ok(threadRes.gaps.includes('email_segments_truncated'));
    const obs = buildEmailObservations(threadRes.text, threadRes.layer);
    assert.ok(obs.signals.length <= 256 && obs.signals.length > 0);
    assert.equal(obs.amendment_observations[0]?.canonical, false);
    assert.ok(performance.now() - startThread < 500, 'thread segmentation and observation lookup must run linearly');
  });
});
