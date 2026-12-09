import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDocumentIntelligence } from '@/lib/documentIntelligence';
import { buildContractRateScheduleRows } from '@/lib/contracts/contractRateScheduleRows';
import { extractNode } from '@/lib/pipeline/nodes/extractNode';
import { normalizeNode } from '@/lib/pipeline/nodes/normalizeNode';
import { extractDocument } from './documentExtraction';

// A deterministic one-page PDF. No preserved customer bytes or metadata are used.
function pdf(lines: readonly string[]): ArrayBuffer {
  const stream = [
    'BT /F1 10 Tf 48 744 Td 16 TL',
    ...lines.map((line, index) =>
      `${index > 0 ? 'T* ' : ''}(${line.replace(/[()\\]/g, '\\$&')}) Tj`),
    'ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1100 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let source = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = source.length;
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const crossReference = source.length;
  source += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) =>
    `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${crossReference}\n%%EOF\n`;
  return new TextEncoder().encode(source).buffer;
}

async function extractContract(id: string, lines: string[]) {
  const documentName = '2026-08-01_Incidental Corporation_debris contract.pdf';
  const bytes = pdf(['SERVICE AGREEMENT', ...lines]);
  const hash = createHash('sha256').update(id).digest('hex');
  const artifactId = [hash.slice(0, 8), hash.slice(8, 12), '4000', '8000', hash.slice(12, 24)].join('-');
  const payload = await extractDocument({
    id,
    document_type: 'contract',
    title: null,
    name: documentName,
    storage_path: 'synthetic/' + id + '.pdf',
  }, bytes, 'application/pdf', documentName, { sourceDocumentId: id, sourceArtifactId: artifactId });
  expect(payload.extraction.mode).toBe('pdf_text');
  const extractionData = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  const extracted = extractNode({
    documentId: id,
    documentType: 'contract',
    documentName,
    documentTitle: null,
    projectName: null,
    relatedDocs: [],
    extractionData,
  });
  const normalized = normalizeNode(extracted).primaryDocument;
  const view = buildDocumentIntelligence({
    documentType: 'contract',
    documentTitle: null,
    documentName,
    projectName: null,
    extractionData,
    relatedDocs: [],
  });
  return { extracted: extracted.primaryDocument, normalized, view };
}

beforeEach(() => {
  vi.stubEnv('EIGHTFORGE_INSTRUCTOR_ENABLED', '0');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('UNSTRUCTURED_API_KEY', '');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network disabled in PR 319 acceptance'); }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('PR 319 independent synthetic contract acceptance', () => {
  it('preserves dates by role through extraction and withholds conflicting dates from interpretation', async () => {
    const { extracted, normalized } = await extractContract('pr319-role-conflict-v1', [
      'Bids will be received until May 12, 2026. Bid date: May 13, 2026.',
      'Following the emergency declaration dated May 1, 2026, this agreement was executed on May 20, 2026.',
      'This agreement is made this 19th day of May, 2026.',
      'Notice to Proceed effective May 21, 2026 and work shall begin May 25, 2026.',
      'Completion date: November 30, 2026. Effective Date: May 22, 2026 or May 23, 2026.',
      'Under T.C.A. 12-3-309. The term shall be twelve months from the effective date.',
      'The agreement may renew for one additional term of six months.',
    ]);
    expect(extracted.typed_fields).toMatchObject({
      contract_date: 'May 20, 2026',
      effective_date: null,
      expiration_date: null,
    });
    expect(extracted.structured_fields).toMatchObject({
      executed_date: 'May 20, 2026',
      effective_date: null,
      expiration_date: null,
      term_end_date: null,
    });
    expect(extracted.typed_fields.date_roles).toEqual([
      expect.objectContaining({ role: 'letting', iso: '2026-05-12' }),
      expect.objectContaining({ role: 'bid', iso: '2026-05-13' }),
      expect.objectContaining({ role: 'executed', iso: '2026-05-20' }),
      expect.objectContaining({ role: 'agreement', iso: '2026-05-19' }),
      expect.objectContaining({ role: 'notice_to_proceed', iso: '2026-05-21' }),
      expect.objectContaining({ role: 'contract_time_start', iso: '2026-05-25' }),
      expect.objectContaining({ role: 'scheduled_completion', iso: '2026-11-30' }),
      expect.objectContaining({ role: 'effective', iso: '2026-05-22' }),
      expect.objectContaining({ role: 'effective', iso: '2026-05-23' }),
    ]);
    expect(extracted.typed_fields.term_observations).toEqual([
      expect.objectContaining({ kind: 'duration', amount: 12, anchor: 'effective_date' }),
      expect.objectContaining({ kind: 'renewal', amount: 6 }),
    ]);
    expect(normalized.fact_map.expiration_date?.value).toBeNull();
    expect(normalized.fact_map.term_end_date?.value).toBeNull();
    expect(normalized.fact_map.date_roles).toBeUndefined();
    expect(normalized.fact_map.term_observations).toBeUndefined();
  });

  it('keeps missing execution and parties missing in both operational readers', async () => {
    const { normalized, view } = await extractContract('pr319-missing-roles-v1', [
      'Proposal pricing between May 15, 2026 and June 20, 2026.',
      'Effective Date: June 1, 2026, subject to approval.',
      'Bids will be received until May 12, 2026.',
      'Work must be completed by November 10, 2026.',
      'Contractor: To Be Determined',
      'Owner: Service Description Unit Price',
    ]);
    expect(normalized.fact_map.executed_date?.value).toBeNull();
    expect(normalized.fact_map.expiration_date?.value).toBeNull();
    expect(normalized.fact_map.contractor_name?.value).toBeNull();
    expect(normalized.fact_map.owner_name?.value).toBeNull();
    expect(view.facts).toMatchObject({ contractor_name: null, owner_name: null });
  });

  it('selects defined parties, bounds provisions and keeps service prices in mixed wage material', async () => {
    const { extracted, normalized, view } = await extractContract('pr319-party-prices-v1', [
      'Contractor: Incidental Offer LLC',
      'This contract is between the State of Tennessee, acting by and through the Department of General Services (the "State") and Red Clay Recovery LLC (hereinafter "Contractor").',
      '7.1 Insurance',
      'The contractor shall keep commercial general liability coverage',
      'including $1,000,000 per claim.',
      '7.2 Bonding',
      'A performance bond is required.',
      '8. Timing',
      'The minimum wage is $19.00 per hour but the contract service rate is $75.00 per hour.',
      'Employees shall be paid overtime pay of $29.00 per hour.',
      'Prevailing Wage Table',
      'Classification | Unit | Wage Rate',
      'Mechanic | Hour | $23.00 per hour',
      'Laborer | Hour | $22.00 per hour',
      'Contract Price Schedule',
      'Description | Unit | Base Wage | Contract Price',
      'Overtime haulage | Hour | $31.00 per hour | $88.00 per hour',
      'Standard haulage | Hour | $22.00 per hour | $55.00 per hour',
    ]);
    expect(extracted.structured_fields).toMatchObject({
      contractor_name: 'Red Clay Recovery LLC',
      contractor_name_source: 'explicit_definition',
      owner_name: 'State of Tennessee',
    });
    expect(normalized.fact_map.contractor_name?.value).toBe('Red Clay Recovery LLC');
    expect(view.facts).toMatchObject({ contractor_name: 'Red Clay Recovery LLC', owner_name: 'State of Tennessee' });
    expect(extracted.typed_fields.insurance_requirements).toContain('$1,000,000 per claim.');
    expect(extracted.typed_fields.insurance_requirements).not.toContain('7.2 Bonding');
    expect(extracted.typed_fields.rate_table).toEqual([75, 88, 55].map((amount) => expect.objectContaining({ rate_amount: amount })));
    expect(extracted.section_signals.rate_section_present).toBe(true);
  });

  it('keeps a standalone wage schedule out of the pricing candidates and section signals', async () => {
    const wageTable = [
      'Prevailing Wage Table',
      'Classification | Unit | Wage Rate',
      'Mechanic | Hour | $23.00 per hour',
      'Laborer | Hour | $22.00 per hour',
    ];
    const { extracted } = await extractContract('pr319-wages-only-v1', wageTable);
    expect(extracted.typed_fields.rate_table).toEqual([]);
    expect(extracted.section_signals.rate_section_present).toBe(false);
    expect(buildContractRateScheduleRows({
      rateTable: extracted.typed_fields.rate_table,
      sourceEntries: [{ id: 'synthetic:wage-page', page: 1, text: wageTable.join('\n') }],
    })).toEqual([]);
  });
});
