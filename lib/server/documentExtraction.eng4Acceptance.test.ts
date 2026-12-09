import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractDocument } from './documentExtraction';

const recognize = vi.hoisted(() => vi.fn());
vi.mock('tesseract.js', () => ({
  createWorker: async () => ({
    setParameters: async () => undefined,
    recognize,
    terminate: async () => undefined,
  }),
}));

// A deterministic one-page PDF. No preserved customer bytes or metadata are used.
function pdf(lines: readonly string[], raster = false): ArrayBuffer {
  const stream = raster ? [
    'q 612 0 0 792 0 0 cm',
    'BI /W 2 /H 2 /BPC 8 /CS /RGB /F /AHx ID FFFFFF000000000000FFFFFF> EI',
    'Q',
  ].join('\n') : [
    'BT /F1 10 Tf 48 744 Td 16 TL',
    ...lines.map((line, index) =>
      `${index > 0 ? 'T* ' : ''}(${line.replace(/[()\\]/g, '\\$&')}) Tj`),
    'ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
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

const contractTerms = [
  'Contract No: CT-1042',
  'Agreement dated 04/15/2026.',
  'The County and Example Services LLC agree to the following terms and conditions.',
  'The contractor shall provide inspection services and supporting records.',
];
const invoiceTerms = [
  'Vendor: Example Services LLC',
  'Bill To: County Public Works',
  'Services performed under Contract CT-1042.',
  'Amount Due: $1,250.00',
  'Please retain this statement as a record of completed inspection services.',
];
const cases = [
  { id: 'invoicing-requirements', family: 'contract', extra: ['SERVICE AGREEMENT', ...contractTerms, 'The contractor shall invoice the County monthly.'] },
  { id: 'number-requirement', family: 'contract', extra: ['SCOPE OF WORK', ...contractTerms, 'Each invoice number and date must be stated in the submission.'] },
  { id: 'number-reference', family: 'contract', extra: ['SCOPE OF WORK', ...contractTerms, 'The Contractor shall reference invoice #INV-501 from the prior period.'] },
  { id: 'misleading-metadata', family: 'contract', name: 'invoice-requirements.pdf', title: 'Invoice Procedures', extra: ['SERVICE AGREEMENT', ...contractTerms, 'Include an itemized invoice with every submission.'] },
  { id: 'uppercase-prose', family: 'contract', extra: ['The INVOICE must be included with each monthly submission.', ...contractTerms] },
  { id: 'uppercase-section', family: 'contract', extra: ['SERVICE AGREEMENT', 'INVOICE', 'The contractor shall submit an invoice each month.', ...contractTerms] },
  { id: 'label-without-value', family: 'contract', extra: ['SCOPE OF WORK', ...contractTerms, 'Bill To:', 'The County will supply the address at award.', 'Include the invoice with supporting records.'] },
  { id: 'labeled-invoice', family: 'invoice', number: 'INV-412', total: 1250, extra: ['INVOICE', 'Invoice No: INV-412', ...invoiceTerms] },
  { id: 'unlabeled-invoice', family: 'invoice', total: 1250, extra: ['INVOICE 2026-412', ...invoiceTerms] },
  { id: 'unnamed-invoice', family: 'invoice', total: 1250, extra: invoiceTerms },
  { id: 'letterhead-before-invoice', family: 'invoice', total: 1250, extra: [
    'Example Services LLC', 'INVOICE', 'Inspection services under Contract CT-1042.',
    'Make all checks payable to Example Services LLC.', 'TOTAL $1,250.00',
  ] },
  { id: 'pay-application', family: 'invoice', extra: ['PAY APPLICATION NO. 3', 'Contract Sum to Date $100,000.00', 'Retainage $5,000.00', ...invoiceTerms] },
  { id: 'g702', family: 'invoice', total: 1250, extra: ['AIA DOCUMENT G702', 'APPLICATION AND CERTIFICATE FOR PAYMENT', 'Application No: 4', 'Original Contract Sum $100,000.00', 'Current Payment Due $1,250.00', ...contractTerms] },
  { id: 'ambiguous', family: 'generic', extra: ['Please retain this summary in the administrative file and contact the records office to update the mailing details.', 'This page provides no identifier or financial detail.'] },
] as const;

beforeEach(() => {
  vi.stubEnv('EIGHTFORGE_INSTRUCTOR_ENABLED', '0');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('UNSTRUCTURED_API_KEY', '');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network disabled in ENG-4 acceptance'); }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('ENG-4 independent synthetic PDF extraction', () => {
  it.each(cases)('dispatches $id through the native PDF route', async (fixture) => {
    const bytes = pdf(fixture.extra);
    const fileName = 'name' in fixture ? fixture.name : `${fixture.id.startsWith('uppercase') ? 'uppercase' : 'scan'}-source.pdf`;
    const result = await extractDocument({
      id: fixture.id, title: 'title' in fixture ? fixture.title : null,
      name: fileName, document_type: null, storage_path: `synthetic/${fixture.id}.pdf`,
    }, bytes, 'application/pdf', fileName);
    expect(result.extraction.mode).toBe('pdf_text');
    expect(result.fields.typed_fields?.schema_type ?? 'generic').toBe(fixture.family);
    if (result.fields.typed_fields?.schema_type === 'invoice') {
      if ('number' in fixture) expect(result.fields.typed_fields.invoice_number).toBe(fixture.number);
      if ('total' in fixture) expect(result.fields.typed_fields.total_amount).toBe(fixture.total);
    } else if (result.fields.typed_fields?.schema_type === 'contract') {
      expect(result.fields.typed_fields.contract_date).toBe('04/15/2026');
    } else {
      expect(result.fields.typed_fields).toBeNull();
    }
  }, 30_000);

  it('leaves a valid PDF with no extractable content on the fallback path', async () => {
    const fileName = 'scan-empty.pdf';
    const result = await extractDocument({
      id: 'empty', title: null, name: fileName, document_type: null, storage_path: 'synthetic/empty.pdf',
    }, pdf([]), 'application/pdf', fileName);
    expect(result.extraction.mode).toBe('pdf_fallback');
    expect(result.fields.typed_fields).toBeNull();
  }, 30_000);

  it.each([
    ['scan-contract', ['AGREEMENT', ...contractTerms, 'The INVOICE must be sent by the tenth business day.'], 'contract'],
    ['scan-invoice', ['INVOICE', 'Invoice No: INV-412', ...invoiceTerms], 'invoice'],
  ] as const)('dispatches %s after deterministic OCR recovery', async (id, lines, family) => {
    // Real image-only PDF, with simulated local engine output. This verifies
    // recovery dispatch independently of the OCR model's recognition accuracy.
    recognize.mockResolvedValue({ data: { text: lines.join('\n'), confidence: 94 } });
    // The existing recovery gate recognizes contract-like filenames.
    const fileName = 'scan-contract-raster.pdf';
    try {
      const result = await extractDocument({
        id, title: null, name: fileName, document_type: null, storage_path: `synthetic/${id}.pdf`,
      }, pdf([], true), 'application/pdf', fileName);
      expect(recognize).toHaveBeenCalled();
      expect(result.extraction.mode).toBe('ocr_recovery');
      expect(result.fields.typed_fields?.schema_type).toBe(family);
      if (result.fields.typed_fields?.schema_type === 'invoice') {
        expect(result.fields.typed_fields.invoice_number).toBe('INV-412');
        expect(result.fields.typed_fields.total_amount).toBe(1250);
      } else if (result.fields.typed_fields?.schema_type === 'contract') {
        expect(result.fields.typed_fields.contract_date).toBe('04/15/2026');
      }
    } finally {
      recognize.mockReset();
    }
  }, 30_000);

  it('records unique byte identities for the independently generated documents', () => {
    const hashes = [...cases.map(({ id, extra }) => [id, pdf(extra)] as const), ['empty', pdf([])] as const, ['raster-recovery-input', pdf([], true)] as const]
      .map(([id, bytes]) => [id, createHash('sha256').update(new Uint8Array(bytes)).digest('hex')]);
    expect(new Set(hashes.map(([, hash]) => hash)).size).toBe(hashes.length);
    if (process.env.EIGHTFORGE_ENG4_PRINT_FIXTURE_HASHES === '1') console.info(JSON.stringify(hashes));
  });
});

