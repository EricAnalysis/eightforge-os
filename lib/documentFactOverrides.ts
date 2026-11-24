export type DocumentFactOverrideActionType = 'add' | 'correct';

export type DocumentFactDisplaySource =
  | 'auto'
  | 'human_added'
  | 'human_corrected';

export type DocumentFactOverrideRow = {
  id: string;
  organization_id: string;
  document_id: string;
  field_key: string;
  value_json: unknown;
  raw_value: string | null;
  action_type: DocumentFactOverrideActionType;
  reason: string | null;
  created_by: string;
  created_at: string;
  is_active: boolean;
  supersedes_override_id: string | null;
  /** V1 final closure: the source this correction was reviewed against (null = unbound). */
  reviewed_source_sha256?: string | null;
  reviewed_source_artifact_id?: string | null;
  reviewed_publication_id?: string | null;
  source_binding_origin?: string | null;
};

export type DocumentFactOverrideRecord = {
  id: string;
  organizationId: string;
  documentId: string;
  fieldKey: string;
  valueJson: unknown;
  rawValue: string | null;
  actionType: DocumentFactOverrideActionType;
  reason: string | null;
  createdBy: string;
  createdAt: string;
  isActive: boolean;
  supersedesOverrideId: string | null;
  /** V1 final closure: the source SHA-256 this correction was reviewed against (null = unbound). */
  reviewedSourceSha256: string | null;
};

export const DOCUMENT_FACT_OVERRIDE_ACTION_TYPES = ['add', 'correct'] as const;

export function isDocumentFactOverrideActionType(
  value: unknown,
): value is DocumentFactOverrideActionType {
  return (
    typeof value === 'string' &&
    (DOCUMENT_FACT_OVERRIDE_ACTION_TYPES as readonly string[]).includes(value)
  );
}

/**
 * A-05: governed fields whose human correction must carry a typed value.
 * A correction overrides governed machine authority, so an unparseable value
 * is refused at write and never served at read (the guarded date overlay used
 * to accept any nonempty string as a date). Other fields keep their existing
 * free-form behaviour.
 */
const CORRECTION_DATE_FIELD_KEYS: ReadonlySet<string> = new Set([
  'contract_date', 'executed_date', 'effective_date', 'expiration_date', 'term_start_date', 'term_end_date',
]);
const CORRECTION_AMOUNT_FIELD_KEYS: ReadonlySet<string> = new Set(['nte_amount', 'contract_ceiling']);

function isCalendarIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export type CorrectionValueCheck = { ok: true } | { ok: false; error: string };

export function validateCorrectionValue(fieldKey: string, value: unknown): CorrectionValueCheck {
  if (value === null || value === undefined) return { ok: false, error: 'valueJson is required' };
  if (CORRECTION_DATE_FIELD_KEYS.has(fieldKey)) {
    return typeof value === 'string' && isCalendarIsoDate(value.trim())
      ? { ok: true }
      : { ok: false, error: `${fieldKey} must be a calendar date (YYYY-MM-DD)` };
  }
  if (CORRECTION_AMOUNT_FIELD_KEYS.has(fieldKey)) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? { ok: true }
      : { ok: false, error: `${fieldKey} must be a positive number` };
  }
  return { ok: true };
}

/**
 * V1 final closure (Audit B): a human decision is source-bound. It applies to
 * current truth only while the document's current source has the SHA-256 it
 * was reviewed against. Identical bytes (re-extraction, retry, re-upload of
 * the same file) keep it current; changed contents make it 'source_changed';
 * a decision recorded without a binding is 'unbound'; a document whose current
 * source cannot be read is 'source_unavailable'. Only 'current' serves; the
 * others stay as history until expressly re-approved.
 */
export type CorrectionSourceBinding = 'current' | 'source_changed' | 'unbound' | 'source_unavailable';

export function correctionSourceBinding(
  reviewedSourceSha256: string | null | undefined,
  currentSourceSha256: string | null | undefined,
): CorrectionSourceBinding {
  if (!reviewedSourceSha256) return 'unbound';
  if (!currentSourceSha256) return 'source_unavailable';
  return reviewedSourceSha256 === currentSourceSha256 ? 'current' : 'source_changed';
}

export function displaySourceFromActionType(
  actionType: DocumentFactOverrideActionType,
): Exclude<DocumentFactDisplaySource, 'auto'> {
  return actionType === 'add' ? 'human_added' : 'human_corrected';
}

export function mapDocumentFactOverrideRow(
  row: DocumentFactOverrideRow,
): DocumentFactOverrideRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    documentId: row.document_id,
    fieldKey: row.field_key,
    valueJson: row.value_json,
    rawValue: row.raw_value,
    actionType: row.action_type,
    reason: row.reason,
    createdBy: row.created_by,
    createdAt: row.created_at,
    isActive: row.is_active,
    supersedesOverrideId: row.supersedes_override_id,
    reviewedSourceSha256: row.reviewed_source_sha256 ?? null,
  };
}

/** Postgres undefined_table / PostgREST table missing from schema cache (PGRST205). */
export function isDocumentFactOverridesTableUnavailableError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  const code = error.code ?? '';
  const msg = (error.message ?? '').toLowerCase();

  if (code === 'PGRST205') return true;

  if (code === '42P01' && msg.includes('document_fact_overrides')) return true;

  if (!msg.includes('document_fact_overrides')) return false;

  return (
    msg.includes('schema cache') ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table')
  );
}
