import { hasComparableContractRate, rateScheduleDimensionFilter } from '@/lib/validator/billingKeys';
import { canonicalInvoiceRateLinkSubjectId, readInvoiceRateMatchInput } from '@/lib/validator/invoiceRateMatchInput';
import {
  buildInvoiceLineToRateMap,
  loadProjectValidatorInput,
} from '@/lib/validator/projectValidator';
import {
  readRowString,
  rowIdentifier,
  type InvoiceLineRow,
  type RateScheduleItem,
} from '@/lib/validator/shared';

const INVOICE_LINE_ID_KEYS = ['id', 'invoice_line_id', 'line_id'] as const;

export type ManualRateLinkOption = {
  documentId: string;
  recordId: string;
  rateCode: string | null;
  description: string | null;
  unitType: string | null;
  rateAmount: number | null;
  canonicalCategory: string | null;
};

export type ManualRateLinkOptionsResult = {
  options: ManualRateLinkOption[];
  recommendedRecordId: string | null;
  activeManualLinkRecordId: string | null;
  invoiceLine: {
    documentId: string;
    subjectId: string;
    lineNumber: string | null;
    description: string | null;
    billingCode: string | null;
  };
};

export class ManualRateLinkOptionsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function lineSubjectId(line: InvoiceLineRow): string {
  return rowIdentifier(line, INVOICE_LINE_ID_KEYS, 'invoice_line');
}

function optionFromRateItem(item: RateScheduleItem): ManualRateLinkOption {
  return {
    documentId: item.source_document_id,
    recordId: item.record_id,
    rateCode: item.rate_code,
    description: item.description,
    unitType: item.unit_type,
    rateAmount: item.rate_amount,
    canonicalCategory: item.canonical_category ?? null,
  };
}

export async function loadManualRateLinkOptions(params: {
  projectId: string;
  organizationId: string;
  invoiceLineSubjectId: string;
}): Promise<ManualRateLinkOptionsResult> {
  const input = await loadProjectValidatorInput(params.projectId);
  if (input.project.organization_id !== params.organizationId) {
    throw new ManualRateLinkOptionsError('Project not found', 404);
  }
  return manualRateLinkOptionsFromInput(input, params.invoiceLineSubjectId);
}

/**
 * The options for one invoice line from an already-built Validator input.
 * Pure, so the B5-C impact preview offers exactly the options the link route
 * would accept, from the same snapshot it previews against.
 */
export function manualRateLinkOptionsFromInput(
  input: Awaited<ReturnType<typeof loadProjectValidatorInput>>,
  invoiceLineSubjectId: string,
): ManualRateLinkOptionsResult {
  const canonicalSubjectId = canonicalInvoiceRateLinkSubjectId(invoiceLineSubjectId);
  const matchingLines = input.invoiceLines.filter((candidate) =>
    canonicalInvoiceRateLinkSubjectId(lineSubjectId(candidate)) === canonicalSubjectId,
  );
  const line = matchingLines.length === 1 ? matchingLines[0] : null;
  if (!line) {
    throw new ManualRateLinkOptionsError('Invoice line not found in canonical project truth', 404);
  }

  const resolvedLineId = lineSubjectId(line);
  const automatedMatch = buildInvoiceLineToRateMap(
    [line],
    input.factLookups.rateScheduleItems,
  ).get(resolvedLineId) ?? null;
  const activeMatch = input.invoiceLineToRateMap.get(resolvedLineId) ?? null;
  const invoiceDocumentId = readRowString(line, ['source_document_id', 'document_id']);
  if (!invoiceDocumentId) {
    throw new ManualRateLinkOptionsError('Invoice line has no source document', 409);
  }

  // FRI acceptance (V1-08/V1-11): only current governing, party-consistent
  // rows with a proven rate can be chosen; an unpriced (withheld or
  // role-unproven) row never becomes applicable through a manual link.
  const currentSources = input.sourceRevisionTimestampByDocument;
  const compatible = rateScheduleDimensionFilter(readInvoiceRateMatchInput(line));
  const options = (currentSources?.has(invoiceDocumentId) ? input.factLookups.rateScheduleItems : [])
    .filter((item) => {
      const requiredDocs = [
        item.source_document_id,
        ...(item.physical_source_document_id ? [item.physical_source_document_id] : []),
        ...(item.physical_source_document_ids ?? []),
      ];
      return requiredDocs.every((documentId) => currentSources?.has(documentId))
        && !item.authored_unverified
        && hasComparableContractRate(item)
        && compatible(item);
    })
    .map(optionFromRateItem)
    .sort((left, right) =>
      (left.rateCode ?? '').localeCompare(right.rateCode ?? '', 'en-US')
      || (left.description ?? '').localeCompare(right.description ?? '', 'en-US')
      || left.recordId.localeCompare(right.recordId, 'en-US'),
    );

  return {
    options,
    recommendedRecordId: automatedMatch && options.some((option) =>
      option.documentId === automatedMatch.source_document_id && option.recordId === automatedMatch.record_id)
      ? automatedMatch.record_id : null,
    activeManualLinkRecordId:
      activeMatch?.match_source_kind === 'manual_link' ? activeMatch.record_id : null,
    invoiceLine: {
      documentId: invoiceDocumentId,
      subjectId: invoiceLineSubjectId,
      lineNumber: readRowString(line, ['line_number', 'line_no', 'item_number']),
      description: readRowString(line, ['description', 'item_description', 'service_description']),
      billingCode: readRowString(line, ['rate_code', 'line_code', 'billing_code', 'code']),
    },
  };
}

export function findManualRateLinkOption(
  result: ManualRateLinkOptionsResult,
  params: { documentId: string; recordId: string },
): ManualRateLinkOption | null {
  return result.options.find((option) =>
    option.documentId === params.documentId && option.recordId === params.recordId,
  ) ?? null;
}
