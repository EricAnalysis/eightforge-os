/**
 * Gate 3 P-C governed scoped reader end to end against a DISPOSABLE
 * PostgreSQL + PostgREST stack (scripts/qualify-gate3-contract-rate-rows.sh),
 * run after the rate-row and invoice suites in each phase. The real invoice
 * extractor and claim-proof producer publish through verified A1
 * (publishNewBlobExtraction); the governed project read goes through the
 * production server reader. Phases (RATE_ROWS_E2E_MODE): authoritative, hold,
 * shadow. Skipped unless RATE_ROWS_E2E_URL and RATE_ROWS_E2E_JWT_SECRET are set.
 *
 * Fixture (seeded by the script): project 301 holds documents 15-18 (18
 * repeats 15's source bytes; 17 is never published), project 302 holds the
 * partial rate-row document 5, project 303 the complete rate-row document 1,
 * project 304 belongs to a second organization and holds document 19.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { assessProjectCompleteness } from '@/lib/canonical/governedFacts';
import { extractInvoiceTypedFields } from '@/lib/invoices/invoiceParser';
import { publishNewBlobExtraction } from '@/lib/server/blobExtractionPublication';
import { attachTypedFieldClaimSpans } from '@/lib/server/documentExtraction';
import { withDocumentProcessingAdmissionHeader } from '@/lib/server/documentProcessingAdmissionContext';
import { readGovernedProjectAuthority, readScopedProjectFacts } from '@/lib/server/governedScopedFactRead';
import { readGuardedContractRateRows } from '@/lib/server/guardedContractRateRowRead';
import { governedRateScheduleAuthority } from '@/lib/validator/guardedContractRateRows';

const url = process.env.RATE_ROWS_E2E_URL;
const secret = process.env.RATE_ROWS_E2E_JWT_SECRET;
const mode = process.env.RATE_ROWS_E2E_MODE ?? 'authoritative';
const ORG = 'e2e00000-0000-4000-8000-000000000001';
const FOREIGN_ORG = 'e2e00000-0000-4000-8000-000000000002';
const project = (n: number) => `e2e00000-0000-4000-8000-000000000${n}`;
const doc = (n: number) => `e2e00000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const art = (n: number) => `e2e00000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;
/** The seeded source bytes: 18 repeats 15's bytes. */
const sha = (n: number) => (n === 18 ? 15 : n).toString(16).padStart(64, '0');

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}

const HEADER = 'ACME DEBRIS SERVICES LLC\nInvoice No. INV-2001\nInvoice Date: 01/15/2026\n'
  + 'Service Period: 01/01/2026 through 01/31/2026\nVendor: Acme Debris Services LLC\nBill To: City of Springfield\nStatus: Open\n'
  + 'Code Description Qty Unit Rate Amount\n1A Vegetative debris hauling 100 CY $50.00 $5,000.00\n';
const EXPLICIT_DUE = `${HEADER}Subtotal: $5,000.00\nSales Tax: $250.00\nInvoice Total: $5,250.00\nAmount Due: $5,250.00`;
const COPIED_DUE = `${HEADER}Invoice Total: $5,000.00`;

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
async function publish(n: number, text: string, organizationId = ORG) {
  return publishNewBlobExtraction(service, { documentId: doc(n), organizationId, data: invoicePayload(text),
    requestId: randomUUID(), verifiedSource: { sourceArtifactId: art(n), sourceSha256: sha(n), storageObjectVersion: 'v1' } });
}

describe.skipIf(!url || !secret)(`governed scoped reader end to end (${mode} mode, disposable PostgREST)`, () => {
  beforeAll(() => {
    service = createClient('http://disposable.invalid', jwt({ role: 'service_role' }), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withDocumentProcessingAdmissionHeader((input, init) => fetch(String(input instanceof Request ? input.url : input)
        .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init)) },
    });
  });

  it.skipIf(mode !== 'authoritative')('serves verified invoice facts scoped, withholds the rest, never a clean project', async () => {
    await publish(15, EXPLICIT_DUE);
    await publish(16, COPIED_DUE);
    await publish(18, EXPLICIT_DUE); // byte-identical re-upload of 15
    await publish(19, EXPLICIT_DUE, FOREIGN_ORG);
    // A human correction on a withheld field (P-B overlay).
    const { error } = await service.from('document_fact_overrides').insert({ organization_id: ORG, document_id: doc(16),
      field_key: 'current_amount_due', value_json: 4000, action_type: 'correct', reason: 'operator verified',
      created_by: 'e2e00000-0000-4000-8000-000000000099' });
    expect(error).toBeNull();

    const authority = await readGovernedProjectAuthority(service, { organizationId: ORG, projectId: project(301),
      requiredSources: [{ family: 'contract', documentIds: [] }] });
    const { facts } = authority;
    expect(facts.status).toBe('read');
    const byId = new Map(facts.documents.map((document) => [document.documentId, document]));
    expect([...byId.keys()].sort()).toEqual([doc(15), doc(16), doc(17), doc(18)]);

    const invoice = byId.get(doc(15))!;
    const served = Object.fromEntries(invoice.facts.map((fact) => [fact.fieldKey, fact]));
    expect(invoice.coverage).toBe('partial');
    expect(served.total_amount).toMatchObject({ scope: 'verified_scoped', valueNumber: 5250 });
    expect(served.current_amount_due).toMatchObject({ scope: 'verified_scoped', valueNumber: 5250 });
    expect(served.invoice_number).toMatchObject({ scope: 'verified_scoped', valueText: 'INV-2001' });
    expect(served.invoice_date).toMatchObject({ scope: 'verified_scoped', valueDate: '2026-01-15' });
    expect(invoice.withheld).toContainEqual(expect.objectContaining({ fieldKey: 'line_item_count',
      reason: 'claim_derived_value_unsupported' }));

    const copied = byId.get(doc(16))!;
    expect(copied.facts.find((fact) => fact.fieldKey === 'total_amount')).toMatchObject({ valueNumber: 5000 });
    expect(copied.facts.some((fact) => fact.fieldKey === 'current_amount_due')).toBe(false);
    expect(copied.withheld).toContainEqual(expect.objectContaining({ fieldKey: 'current_amount_due', verdict: 'unsupported',
      reason: 'amount_due_not_explicit' }));
    expect(authority.corrections).toEqual([expect.objectContaining({ documentId: doc(16), fieldKey: 'current_amount_due',
      value: 4000, machine: 'withheld', displaySource: 'human_corrected' })]);

    expect(byId.get(doc(18))).toMatchObject({ duplicateOfDocumentId: doc(15), facts: [] });
    expect(byId.get(doc(17))).toMatchObject({ status: 'uninitialized', coverage: 'nonserving', facts: [] });
    expect(authority.completeness).toMatchObject({ state: 'incomplete', reasons: [
      `document_nonserving:${doc(17)}:uninitialized`, `document_partial:${doc(15)}`, `document_partial:${doc(16)}`,
      'required_source_missing:contract'] });
    expect(authority.completeness.counts).toMatchObject({ duplicates: 1, contributing: 3 });

    // The complete-only reader is unchanged: a partial generation serves nothing there.
    const { data } = await service.rpc('read_a2_current_document_facts', { p_organization_id: ORG, p_document_id: doc(15) });
    expect((data as Array<{ publication_status: string; fact_id: string | null }>).map((row) => [row.publication_status, row.fact_id]))
      .toEqual([['evidence_qualified_partial', null]]);
  });

  it.skipIf(mode !== 'authoritative')('cross-project and cross-tenant reads are refused', async () => {
    expect((await readScopedProjectFacts(service, ORG, project(304))).status).toBe('not_found');
    expect((await readScopedProjectFacts(service, FOREIGN_ORG, project(301))).status).toBe('not_found');
    const foreign = await readScopedProjectFacts(service, FOREIGN_ORG, project(304));
    expect(foreign.documents.map((document) => document.documentId)).toEqual([doc(19)]);
  });

  it.skipIf(mode !== 'authoritative')('a partial rate schedule is inspectable but never governing; Validator reads stay fenced', async () => {
    const partial = await readGovernedProjectAuthority(service, { organizationId: ORG, projectId: project(302), pricingDocumentIds: [doc(5)] });
    expect(partial.rateAuthority.state).toBe('incomplete');
    expect(partial.rateAuthority.verifiedScopedRows).toBeGreaterThan(0);
    const [schedule] = partial.rateSchedules;
    expect(schedule).toMatchObject({ documentId: doc(5), scheduleAuthority: 'incomplete' });
    for (const row of schedule!.rows) {
      if (row.scope === 'verified_scoped') expect(typeof row.fact.rate).toBe('number');
      else expect(row).toMatchObject({ scope: 'review_required', fact: expect.objectContaining({ rate: null }) });
    }
    // The Validator's complete-only rate reader still serves no row of it.
    const validatorRead = await readGuardedContractRateRows(service, ORG, doc(5));
    expect(validatorRead.rows.every((row) => row.fact === null)).toBe(true);
    // The Validator's rate-schedule state from these reads: verified rows in an incomplete generation.
    expect(governedRateScheduleAuthority({ rateDocumentIds: [doc(5)], reads: new Map([[doc(5), validatorRead]]),
      priceableItems: [], withheldRowCount: 0 }).authority).toBe('verified_incomplete');

    const governing = await readGovernedProjectAuthority(service, { organizationId: ORG, projectId: project(303), pricingDocumentIds: [doc(1)] });
    expect(governing.rateAuthority).toMatchObject({ state: 'governing', verifiedScopedRows: 0 });
    const completeRead = await readGuardedContractRateRows(service, ORG, doc(1));
    const governed = governedRateScheduleAuthority({ rateDocumentIds: [doc(1)], reads: new Map([[doc(1), completeRead]]),
      priceableItems: [{ source_document_id: doc(1), record_id: 'priced' }], withheldRowCount: 0 });
    expect(governed.authority).toBe('governing');
    expect(governed.pages.length).toBeGreaterThan(0);
    for (const ref of governed.pages) {
      expect(ref).toMatchObject({ documentId: doc(1), page: 3, basis: 'verified_rate_row', generationId: completeRead.generationId });
    }
  });

  it.skipIf(mode !== 'hold')('Processing Hold refuses new publication but leaves served reads unchanged', async () => {
    await expect(publish(17, EXPLICIT_DUE)).rejects.toThrow();
    const facts = await readScopedProjectFacts(service, ORG, project(301));
    const byId = new Map(facts.documents.map((document) => [document.documentId, document]));
    expect(byId.get(doc(17))).toMatchObject({ status: 'uninitialized', facts: [] });
    expect(byId.get(doc(15))!.facts.find((fact) => fact.fieldKey === 'total_amount')).toMatchObject({ valueNumber: 5250 });
  });

  it.skipIf(mode !== 'shadow')('shadow mode serves nothing and the project is nonserving', async () => {
    const facts = await readScopedProjectFacts(service, ORG, project(301));
    expect(facts.documents.every((document) => document.status === 'shadow' && document.facts.length === 0)).toBe(true);
    expect(assessProjectCompleteness(facts).state).toBe('nonserving');
  });
});
