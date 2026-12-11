import { afterEach, describe, expect, it } from 'vitest';
import { extractDocument } from '@/lib/server/documentExtraction';
import { resolveDocumentPrecedence, resolveDocumentTruthCategoryIds, inferGoverningDocumentFamily } from '@/lib/documentPrecedence';
import { pipelineResultToIntelligence, runDocumentPipeline } from '@/lib/pipeline/documentPipeline';
import { mapIntelligenceToPersistenceRows } from '@/lib/server/intelligenceAdapter';
import { CORRESPONDENCE_REVIEW_DECISION_ID, CORRESPONDENCE_REVIEW_TASK_ID } from '@/lib/skills/correspondenceReview';

// V1 native email (flag EIGHTFORGE_EMAIL_EXTRACTION_ENABLED, default off).
// Synthetic correspondence only; the real reference email is exercised by the
// corpus acceptance test, never committed.
const EMAIL = [
  'From: Pat Example <pat@contractor.example>',
  'To: Lee Sample <lee@city.example>',
  'Subject: Agreement Update - Compensation',
  'Date: Fri, 28 Aug 2026 16:13:46 +0000',
  'Message-ID: <m1@example.test>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/plain; charset="utf-8"',
  '',
  'We mutually accept the amendment increasing the not-to-exceed amount in Section 3.1 to $1.5 million.',
  'Contractor: Example Hauling LLC',
  'Effective Date: September 1, 2026',
  '--b1',
  'Content-Type: text/html; charset="utf-8"',
  '',
  '<p>We mutually accept the amendment increasing the not-to-exceed amount in Section 3.1 to $1.5 million.</p>',
  '--b1--',
  '',
].join('\r\n');

const bytesOf = (text: string) => {
  const encoded = new TextEncoder().encode(text);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
};
type Payload = Record<string, any>;
async function extract(name: string, mime: string, documentType: string | null = 'contract'): Promise<Payload> {
  return await extractDocument({ id: 'doc-1', title: name, name, document_type: documentType, storage_path: `t/${name}` },
    bytesOf(EMAIL), mime, name, { sourceArtifactId: 'artifact-1', sourceDocumentId: 'doc-1' }) as unknown as Payload;
}

afterEach(() => { delete process.env.EIGHTFORGE_EMAIL_EXTRACTION_ENABLED; });

describe('native email extraction (flag-gated)', { timeout: 60000 }, () => {
  it('withholds email content with the flag off even when an upload declares text/plain', async () => {
    for (const mime of ['message/rfc822', 'text/plain']) {
      const payload = await extract('update.eml', mime);
      expect(payload.extraction).toMatchObject({
        mode: 'binary_fallback', text_preview: null, detected_document_type: 'email_correspondence',
      });
      expect(payload.fields.typed_fields ?? null).toBeNull();
      expect(payload.extraction.content_layers_v1?.email_message_v1).toBeUndefined();
    }
  });

  it('keeps older printed correspondence with typed fields out of contract normalization', () => {
    const result = runDocumentPipeline({
      documentId: 'old-message',
      documentTitle: 'Fw: Agreement Update - Compensation',
      documentName: 'forwarded-email.pdf',
      documentType: 'contract',
      projectName: 'Test project',
      relatedDocs: [],
      extractionData: {
        fields: { typed_fields: { contract_ceiling: 1500000, contractor_name: 'Example Hauling' } },
        extraction: { text_preview: 'We mutually accept the amendment increasing compensation.' },
      },
    });
    expect(result.handled).toBe(true);
    expect(result.primaryDocument.family).toBe('generic');
    expect(result.primaryDocument.facts).toEqual([]);
    expect(result.contractAnalysis ?? null).toBeNull();
  });

  it('flag on: one evidence page from the parsed message, provenance layer, no typed fields', async () => {
    process.env.EIGHTFORGE_EMAIL_EXTRACTION_ENABLED = '1';
    for (const mime of ['message/rfc822', 'text/plain', 'application/octet-stream']) {
      const payload = await extract('Fw_ Agreement Update.eml', mime);
      expect(payload.extraction.mode).toBe('email');
      expect(payload.fields.detected_document_type).toBe('email_correspondence');
      expect(payload.fields.typed_fields).toBeNull();
      const ev = payload.extraction.evidence_v1;
      expect(ev.page_text).toHaveLength(1);
      expect(ev.page_text[0].source_method).toBe('email');
      expect(ev.page_text[0].text).not.toMatch(/<\/?p>|Content-Type|boundary|--b1/);
      // Exactly one body: the alternative's text is not extracted twice.
      expect(ev.page_text[0].text.match(/mutually accept/g)).toHaveLength(1);
      expect(ev.structured_fields).toEqual({});
      expect(ev.claim_spans).toBeUndefined();
      const layers = payload.extraction.content_layers_v1;
      expect(layers.document_text_coverage_v1).toMatchObject({ parser: 'email_mime_v1', source_method: 'email', page_count: 1 });
      expect(layers.email_message_v1.headers.message_id).toBe('<m1@example.test>');
      const obs = layers.email_observations_v1.amendment_observations[0];
      expect(obs).toMatchObject({ referenced_sections: ['3.1'], governing: false, canonical: false,
        authority: 'unconfirmed_correspondence' });
      expect(obs.stated_amounts[0]).toMatchObject({ expression: '$1.5 million', reading_status: 'scaled', value: 1500000 });
    }
  });

  it('flag on: no typed, structured or ceiling-bearing field is derived from an email', async () => {
    process.env.EIGHTFORGE_EMAIL_EXTRACTION_ENABLED = '1';
    const payload = await extract('update.eml', 'message/rfc822');
    expect(payload.fields.typed_fields).toBeNull();
    expect(payload.extraction.detected_document_type).toBe('email_correspondence');
    expect(payload.extraction.evidence_v1.structured_fields).toEqual({});
    const serialized = JSON.stringify({ fields: payload.fields, structured: payload.extraction.evidence_v1.structured_fields });
    for (const key of ['nte_amount', 'contract_ceiling', 'contractor_name', 'vendor_name', 'owner_name', 'effective_date']) {
      expect(serialized).not.toContain(`"${key}"`);
    }
  });

  it('flag on: a rejected message yields no evidence page and an honest rejection', async () => {
    process.env.EIGHTFORGE_EMAIL_EXTRACTION_ENABLED = '1';
    const payload = await extractDocument({ id: 'doc-2', title: 'x.eml', name: 'x.eml', document_type: null, storage_path: 't/x.eml' },
      bytesOf('not a header line\r\n\r\nbody'), 'message/rfc822', 'x.eml') as unknown as Payload;
    expect(payload.extraction.evidence_v1.page_text).toEqual([]);
    expect(payload.extraction.content_layers_v1.document_text_coverage_v1).toMatchObject({ complete: false, gaps: ['email_header_malformed'] });
    expect(payload.extraction.content_layers_v1.email_message_v1.rejected).toBe('email_header_malformed');
  });

  it('flag on: real extracted .eml flows end-to-end through runDocumentPipeline and persistence mapping with zero canonical facts', async () => {
    process.env.EIGHTFORGE_EMAIL_EXTRACTION_ENABLED = '1';
    for (const documentType of ['other', 'contract'] as const) {
      const payload = await extract('Fw_ Agreement Update.eml', 'message/rfc822', documentType);
      expect(payload.extraction.physical_page_provenance_v1).toMatchObject({
        capture_state: 'not_applicable_non_paginated',
      });
      const pipelineResult = runDocumentPipeline({
        documentId: 'doc-1',
        documentType,
        documentName: 'Fw_ Agreement Update.eml',
        documentTitle: 'Fw: Agreement Update - Compensation',
        projectName: 'Neenah',
        extractionData: payload,
        relatedDocs: [],
      });
      expect(pipelineResult.handled).toBe(true);
      expect(pipelineResult.facts).toEqual({});
      expect(pipelineResult.primaryDocument.facts).toEqual([]);
      expect(pipelineResult.contractAnalysis ?? null).toBeNull();
      expect(pipelineResult.decisions.map((decision) => decision.id)).toContain(CORRESPONDENCE_REVIEW_DECISION_ID);
      expect(pipelineResult.actions.map((action) => action.id)).toContain(CORRESPONDENCE_REVIEW_TASK_ID);

      const intelligence = pipelineResultToIntelligence(pipelineResult);
      const mapped = mapIntelligenceToPersistenceRows({
        documentId: 'doc-1',
        organizationId: 'org-1',
        intelligence,
        relatedDocs: [],
      });
      expect(mapped.executionTrace.facts).toEqual({});
      expect(mapped.decisions).toHaveLength(1);
      expect(mapped.tasks).toHaveLength(1);
    }
  });
});

describe('email precedence boundary', () => {
  const email = { id: 'email', project_id: 'p', title: 'Contract Amendment - Compensation', name: '1700000000-Fw_ Agreement Update.eml',
    document_type: 'contract', created_at: '2026-08-28T00:00:00.000Z' };
  const signed = { id: 'signed', project_id: 'p', title: 'Signed Agreement', name: 'Contract Signed.pdf',
    document_type: 'contract', created_at: '2026-06-01T00:00:00.000Z' };

  it('an email never infers a governing family from its type, title or name', () => {
    expect(inferGoverningDocumentFamily(email)).toBeNull();
    expect(inferGoverningDocumentFamily({ ...email, document_role: 'contract_amendment' })).toBe('contract');
  });

  it('keeps an attached native email out of the contract pricing category', () => {
    const relationships = [{
      project_id: 'p', source_document_id: email.id, target_document_id: signed.id,
      relationship_type: 'attached_to',
    }];
    const families = resolveDocumentPrecedence({ documents: [email, signed], relationships });
    expect(families.find((family) => family.family === 'contract')?.governing_document_id).toBe(signed.id);
    expect(resolveDocumentTruthCategoryIds({ families, relationships }).pricing).toEqual([signed.id]);
  });

  it('with no contract present the email is still not governing; with a signed contract, the contract governs', () => {
    const alone = resolveDocumentPrecedence({ documents: [email] });
    expect(alone.find((f) => f.family === 'contract')?.governing_document_id ?? null).toBeNull();
    const both = resolveDocumentPrecedence({ documents: [signed, { ...email, authority_status: 'reference_only' }] });
    expect(both.find((f) => f.family === 'contract')?.governing_document_id).toBe('signed');
    expect(resolveDocumentTruthCategoryIds({ families: both }).contract_identity).toEqual(['signed']);
  });
});
