import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';

import { parseEmlMessage } from './emlMessage';
import { buildEmailObservations } from './emailObservations';
import { resolveDocumentPrecedence } from '@/lib/documentPrecedence';

/**
 * Neenah, WI (WI26001) reference correspondence: "Fw_ Agreement Update -
 * Compensation(1).eml". Read from NEENAH_CORPUS_ROOT (the folder holding it),
 * pinned by sha256, skipped when absent. Never committed: it carries personal
 * contact details. Assertions use structure, offsets and domains only.
 */
const FILE = 'Fw_ Agreement Update - Compensation(1).eml';
const SHA256 = '05907e6adb247ca5e8541b877611dae1027fe229ee02379d51fda3c6885d7c8b';
const root = process.env.NEENAH_CORPUS_ROOT;
const path = root ? join(root, FILE) : null;
const available = path !== null && existsSync(path);

describe.skipIf(!available)('Neenah reference email (corpus, pinned)', () => {
  const bytes = available ? new Uint8Array(readFileSync(path!)) : new Uint8Array();
  const r = parseEmlMessage(bytes);
  const p = r as Extract<typeof r, { status: 'parsed' }>;

  it('N-0 the corpus file is the pinned reference', () => {
    assert.equal(createHash('sha256').update(bytes).digest('hex'), SHA256);
    assert.equal(r.status, 'parsed');
  });

  it('N-1 one container and two leaves; text/plain chosen; no attachments', () => {
    assert.deepEqual(p.layer.parts.map((x) => [x.content_type, x.role]), [
      ['multipart/alternative', 'container'], ['text/plain', 'body_text'], ['text/html', 'body_alternative_unused']]);
    assert.equal(p.layer.attachments.length, 0);
    // Only gap allowed: the source's own replacement character.
    assert.ok(p.gaps.every((g) => g === 'email_decoding_lossy'), p.gaps.join(','));
  });

  it('N-3 outer headers: date resolved, ids parsed, unauthenticated file headers', () => {
    assert.equal(p.layer.headers.date?.utc, '2026-08-28T16:13:46Z');
    assert.ok(p.layer.headers.message_id && p.layer.headers.in_reply_to);
    assert.equal(p.layer.headers.references.length, 3);
    assert.equal(p.layer.headers.authenticated, false);
  });

  it('N-4/N-5 three claimed-in-body segments with honest timezones; structural chronology only', () => {
    assert.deepEqual(p.layer.thread_segments.map((s) => [s.depth, s.marker_rule]),
      [[1, 'outlook_forward@1'], [2, 'apple_forwarded@1'], [3, 'on_wrote@1']]);
    assert.deepEqual(p.layer.thread_segments.map((s) => s.claimed.date?.tz), ['unresolved', 'abbreviation', 'unresolved']);
    assert.equal(p.layer.thread_segments[1]!.claimed.date?.utc, '2026-08-12T18:05:16Z');
    assert.equal(p.layer.chronology, 'structural_only');
    assert.ok(p.layer.thread_segments.every((s) => s.authority === 'claimed_in_body'));
  });

  it('N-6/N-7 a reviewable proposed compensation change, accepted in the reply, not governing', () => {
    const obs = buildEmailObservations(p.text, p.layer);
    const o = obs.amendment_observations[0]!;
    assert.deepEqual(o.referenced_sections, ['3.1']);
    assert.ok(o.stated_amounts.length > 0 && o.stated_amounts.every((a) => a.reading_status === 'scaled' && a.value === 1500000));
    const byId = new Map(obs.signals.map((s) => [s.signal_id, s]));
    const proposalDepths = o.proposal_signal_ids.map((id) => byId.get(id)!.segment.depth);
    assert.ok(proposalDepths.includes(3), 'the original proposal is in the quoted (depth 3) message');
    const accept = o.acceptance_signal_ids.map((id) => byId.get(id)!);
    assert.ok(accept.length > 0 && accept.every((s) => s.segment.depth === 2), 'acceptance is in the reply (depth 2)');
    assert.ok(o.acceptance_request_signal_ids.some((id) => byId.get(id)!.segment.depth === 3), 'the request for acceptance stays a request');
    const proposer = p.layer.thread_segments[2]!.claimed.from_domain;
    const acceptor = p.layer.thread_segments[1]!.claimed.from_domain;
    assert.ok(proposer && acceptor && proposer !== acceptor, 'proposal and acceptance come from different domains');
    assert.equal(o.formal_instrument_pending, true, 'the forwarder says a more formal document will follow');
    assert.deepEqual([o.governing, o.canonical, o.authority], [false, false, 'unconfirmed_correspondence']);
    for (const s of obs.signals) assert.equal(p.text.slice(s.page_range[0], s.page_range[1]), s.quote);
  });

  it('N-9 precedence: the email never displaces the signed contract and never governs alone', () => {
    const email = { id: 'eml', project_id: 'wi26001', title: 'Fw: Agreement Update - Compensation', name: '1-Fw_ Agreement Update.eml',
      document_type: 'other', document_role: 'supporting_attachment', authority_status: 'reference_only', created_at: '2026-08-28T16:13:46Z' };
    const signed = { id: 'contract', project_id: 'wi26001', title: 'Neenah, WI Contract Emergency Signed', name: 'contract.pdf',
      document_type: 'contract', created_at: '2026-06-01T00:00:00Z' };
    assert.equal(resolveDocumentPrecedence({ documents: [signed, email] }).find((f) => f.family === 'contract')?.governing_document_id, 'contract');
    assert.equal(resolveDocumentPrecedence({ documents: [email] }).find((f) => f.family === 'contract')?.governing_document_id ?? null, null);
  });

  it('N-11/N-14 the body replays to the text/plain part; no HTML reaches the page', () => {
    const body = p.layer.rendered_map.find((m) => m.kind === 'body')!;
    assert.equal(body.kind === 'body' && body.part_path, '1');
    const part = p.layer.parts[1]!;
    const encoded = Buffer.from(bytes.slice(part.raw_range[0], part.raw_range[1])).toString('latin1');
    const decoded = Buffer.from(encoded.replace(/\s/g, ''), 'base64');
    assert.equal(createHash('sha256').update(decoded).digest('hex'), part.decoded_sha256);
    const normalized = new TextDecoder('utf-8').decode(decoded).replace(/\r\n?/g, '\n');
    assert.equal(p.text.slice(body.page_range[0], body.page_range[1]), normalized);
    assert.ok(!/<\/?(p|div|span|html|body|br)\b/i.test(p.text.slice(body.page_range[0])));
  });
});
