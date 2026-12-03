/**
 * Gate 3 invoice claim proofs end to end against a DISPOSABLE PostgreSQL +
 * PostgREST stack (scripts/qualify-gate3-contract-rate-rows.sh): the real
 * invoice extractor and claim-proof producer, verified A1 publication through
 * the production client (publishNewBlobExtraction, which binds normalization
 * itself), and the A2 candidate ledger. Phases (RATE_ROWS_E2E_MODE):
 * authoritative, hold (Processing Hold active, no admission for the invoice
 * documents), shadow. Skipped unless RATE_ROWS_E2E_URL and
 * RATE_ROWS_E2E_JWT_SECRET are set.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { extractInvoiceTypedFields } from '@/lib/invoices/invoiceParser';
import { publishNewBlobExtraction } from '@/lib/server/blobExtractionPublication';
import { attachTypedFieldClaimSpans } from '@/lib/server/documentExtraction';
import { withDocumentProcessingAdmissionHeader } from '@/lib/server/documentProcessingAdmissionContext';

const url = process.env.RATE_ROWS_E2E_URL;
const secret = process.env.RATE_ROWS_E2E_JWT_SECRET;
const mode = process.env.RATE_ROWS_E2E_MODE ?? 'authoritative';
const ORG = 'e2e00000-0000-4000-8000-000000000001';
const SHA = 'a'.repeat(64);
const doc = (n: number) => `e2e00000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const art = (n: number) => `e2e00000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}

const HEADER = 'ACME DEBRIS SERVICES LLC\nInvoice No. INV-1047\nInvoice Date: 01/15/2026\n'
  + 'Service Period: 01/01/2026 through 01/31/2026\nVendor: Acme Debris Services LLC\nBill To: City of Springfield\nStatus: Open\n'
  + 'Code Description Qty Unit Rate Amount\n1A Vegetative debris hauling 100 CY $50.00 $5,000.00\n';

/** The production extraction of an invoice page: typed fields, then claim proofs. */
function invoicePayload(text: string): Record<string, unknown> {
  const payload = {
    fields: { detected_document_type: 'invoice', typed_fields: extractInvoiceTypedFields({ text }) },
    extraction: { evidence_v1: { parser_version: 'evidence_v1', page_text: [{ page_number: 1, text, source_method: 'pdf_text' }],
      structured_fields: {}, section_signals: {} } },
  };
  attachTypedFieldClaimSpans(payload as never);
  return payload;
}

let service: SupabaseClient;
async function publish(n: number, text: string) {
  return publishNewBlobExtraction(service, { documentId: doc(n), organizationId: ORG, data: invoicePayload(text),
    requestId: randomUUID(), verifiedSource: { sourceArtifactId: art(n), sourceSha256: SHA, storageObjectVersion: 'v1' } });
}
async function ledger(n: number, owner = 'normalization') {
  const { data: gens, error } = await service.from('source_output_generations').select('id, status')
    .eq('document_id', doc(n)).eq('owner', owner).order('created_at');
  if (error) throw new Error(error.message);
  const last = gens?.at(-1);
  if (!last) return { status: null, fields: {} as Record<string, [string, string | null]> };
  const { data, error: e2 } = await service.from('source_output_generation_candidates')
    .select('fact, evidence_verdict, withholding_reason').eq('generation_id', last.id);
  if (e2) throw new Error(e2.message);
  return { status: last.status as string, fields: Object.fromEntries((data ?? []).map((c: { fact: { field_key: string };
    evidence_verdict: string; withholding_reason: string | null }) => [c.fact.field_key, [c.evidence_verdict, c.withholding_reason]])) };
}

describe.skipIf(!url || !secret)(`invoice claim proofs end to end (${mode} mode, disposable PostgREST)`, () => {
  beforeAll(() => {
    service = createClient('http://disposable.invalid', jwt({ role: 'service_role' }), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withDocumentProcessingAdmissionHeader((input, init) => fetch(String(input instanceof Request ? input.url : input)
        .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init)) },
    });
  });

  it.skipIf(mode !== 'authoritative')('verifies label-bound invoice fields through A1 publication; withholds the rest precisely', async () => {
    await publish(11, `${HEADER}Subtotal: $5,000.00\nSales Tax: $250.00\nRetainage Total 500.00\nInvoice Total: $5,250.00\nAmount Due: $4,750.00`);
    const { status, fields } = await ledger(11);
    expect(status).toBe('evidence_qualified_partial');
    for (const key of ['invoice_number', 'invoice_number_raw', 'invoice_date', 'period_start', 'period_end', 'vendor_name',
      'client_name', 'invoice_status', 'subtotal_amount', 'total_amount', 'current_amount_due']) {
      expect([key, fields[key]]).toEqual([key, ['verified', null]]);
    }
    expect(fields.line_item_count).toEqual(['pending', 'claim_derived_value_unsupported']);
  });

  it.skipIf(mode !== 'authoritative')('never verifies an amount due copied from the total', async () => {
    await publish(12, `${HEADER}Invoice Total: $5,000.00`);
    const { fields } = await ledger(12);
    expect(fields.total_amount).toEqual(['verified', null]);
    expect(fields.current_amount_due).toEqual(['unsupported', 'amount_due_not_explicit']);
  });

  it.skipIf(mode !== 'hold')('Processing Hold refuses an unadmitted invoice publication; nothing is promoted', async () => {
    await expect(publish(13, `${HEADER}Invoice Total: $5,000.00`)).rejects.toThrow();
    expect((await ledger(13)).status).toBeNull();
  });

  it.skipIf(mode !== 'shadow')('shadow mode promotes no authoritative invoice facts', async () => {
    await publish(14, `${HEADER}Invoice Total: $5,000.00\nAmount Due: $5,000.00`).catch(() => null);
    expect((await ledger(14)).status).toBeNull();
  });
});
