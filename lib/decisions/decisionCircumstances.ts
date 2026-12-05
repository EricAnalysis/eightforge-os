/**
 * Whether a regenerated decision describes the same circumstances a person
 * already decided. Pure. Run ids, timestamps and generated wording that carries
 * no evidence are left out; anything else that differs asks for a new review.
 */

export const INTELLIGENCE_CIRCUMSTANCE_KEYS = [
  'intelligence_status',
  'rule_id',
  'field_key',
  'expected_value',
  'observed_value',
  'expected_location',
  'normalized_severity',
  'reason',
  'source_refs',
  'fact_refs',
  'missing_source_context',
  'applied_governing_document_id',
] as const;

export const RULE_ENGINE_CIRCUMSTANCE_KEYS = ['rule_id', 'matched_conditions'] as const;

export const DOCUMENT_DECISION_CIRCUMSTANCE_KEYS = [
  'decision_value',
  'matched_rule_key',
  'document_type',
] as const;

type Details = Record<string, unknown> | null | undefined;

function stable(value: unknown): string {
  if (Array.isArray(value)) {
    const entries = value.map(stable);
    // Reference lists carry no order; structured entries keep theirs.
    if (value.every((entry) => typeof entry === 'string')) entries.sort();
    return `[${entries.join(',')}]`;
  }
  if (value != null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sameDecisionCircumstances(
  previous: Details,
  next: Details,
  keys: readonly string[],
): boolean {
  return keys.every((key) => stable(previous?.[key]) === stable(next?.[key]));
}

/** Links a new review requirement to the decision it follows. */
export function recurrenceDetails(
  previous: { id: string; status: string },
  humanClosed: boolean,
): Record<string, unknown> {
  return {
    recurrence_of: previous.id,
    ...(humanClosed
      ? { prior_human_disposition: { decision_id: previous.id, status: previous.status } }
      : {}),
  };
}

/** Keeps the recurrence link when a later generation rewrites a decision's details. */
export function carriedRecurrenceDetails(details: Details): Record<string, unknown> {
  return {
    ...(details?.recurrence_of != null ? { recurrence_of: details.recurrence_of } : {}),
    ...(details?.prior_human_disposition != null
      ? { prior_human_disposition: details.prior_human_disposition }
      : {}),
  };
}
