import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { extractNode } from '@/lib/pipeline/nodes/extractNode';
import { normalizeNode } from '@/lib/pipeline/nodes/normalizeNode';
import type { EvidenceObject } from '@/lib/extraction/types';
import { buildDocumentIntelligence } from '@/lib/documentIntelligence';
import type { DocumentIntelligenceOutput } from '@/lib/types/documentIntelligence';

/**
 * F-3 in the legacy ceiling producers that feed contract_ceiling / NTE facts
 * (normalizeNode, invoice intelligence). They share the evidence_v1 reader.
 */

function pdfEvidence(documentId: string, text: string): EvidenceObject {
  return {
    id: `ev-${documentId}`, kind: 'text', source_type: 'pdf', source_document_id: documentId,
    description: text, text, location: { page: 3, label: 'Page 3' }, confidence: 0.9, weak: false,
  };
}

function contractCeiling(text: string): unknown {
  const documentId = `ceiling-${text.length}`;
  const extracted = extractNode({
    documentId, documentType: 'contract', documentName: 'c.pdf', documentTitle: 'C', projectName: null,
    extractionData: {
      fields: { typed_fields: {} },
      extraction: {
        text_preview: text,
        content_layers_v1: { pdf: { evidence: [pdfEvidence(documentId, text)], tables: { tables: [] } } },
      },
    },
    relatedDocs: [],
  });
  return normalizeNode(extracted).primaryDocument.fact_map.contract_ceiling?.value ?? null;
}

function invoiceContractCeiling(contractText: string, typedNte?: unknown): string {
  return JSON.stringify(buildDocumentIntelligence({
    documentType: 'invoice', documentTitle: 'Invoice', documentName: 'invoice.pdf', projectName: 'P',
    extractionData: {
      fields: { typed_fields: { invoice_number: 'INV-1', vendor_name: 'Acme Co', current_amount_due: 500 } },
      extraction: { text_preview: '' },
    },
    relatedDocs: [{
      id: 'c-1', document_type: 'contract', name: 'c.pdf', title: 'C',
      extraction: {
        fields: { typed_fields: typedNte === undefined ? {} : { nte_amount: typedNte } },
        extraction: { text_preview: contractText },
      },
    }],
  }) as DocumentIntelligenceOutput);
}

describe('legacy contract ceiling producers (F-3)', () => {
  it('normalizeNode reads "$1.5 million" as 1,500,000', () => {
    assert.equal(contractCeiling('The total compensation shall not to exceed $1.5 million for all services.'), 1500000);
  });

  it('normalizeNode reads labeled abbreviations and keeps exact amounts', () => {
    assert.equal(contractCeiling('Maximum amount: $2.25M'), 2250000);
    assert.equal(contractCeiling('The contract shall not to exceed $1,500,000 for all services.'), 1500000);
  });

  it('normalizeNode withholds a truncated or unsupported ceiling expression', () => {
    assert.equal(contractCeiling('The total compensation shall not to exceed $1.5 mil.'), null);
    assert.equal(contractCeiling('Maximum amount: $1,500,000.123'), null);
  });

  it('invoice intelligence reads the related contract ceiling as a whole expression', () => {
    assert.match(invoiceContractCeiling('The contract amount is not to exceed $1.5 million.'), /"contract_ceiling_amount":1500000[,}]/);
    assert.match(invoiceContractCeiling('The contract amount is not to exceed $1,500,000.'), /"contract_ceiling_amount":1500000[,}]/);
    assert.doesNotMatch(invoiceContractCeiling('The contract amount is not to exceed $1.5 million.'), /"contract_ceiling_amount":1\.5[,}]/);
  });

  it('invoice intelligence does not read a section number or a proposed amount as the ceiling', () => {
    const neenahLike = 'the City will increase the not-to-exceed amount in Section 3.1 to $1.5 million';
    assert.doesNotMatch(invoiceContractCeiling(neenahLike), /"contract_ceiling_amount":3\.1[,}]/);
    assert.match(invoiceContractCeiling('the proposed not-to-exceed amount is $1.5 million'), /"contract_ceiling_amount":null/);
  });

  it('a typed nte_amount string is read as one expression', () => {
    assert.match(invoiceContractCeiling('', '$1.5 million'), /"contract_ceiling_amount":1500000[,}]/);
    assert.match(invoiceContractCeiling('', '$1.5 mil'), /"contract_ceiling_amount":null/);
    assert.match(invoiceContractCeiling('', 1500000), /"contract_ceiling_amount":1500000[,}]/);
  });
});
