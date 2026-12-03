/**
 * V1 R-10 (owner decision): a fact review is not a canonical correction.
 *
 * A review can confirm that an extracted value is right, or flag it for
 * follow-up. It never establishes a value: an operator correction must use the
 * source-bound correction contract (document_fact_overrides). So a `corrected`
 * review never supplies a value, and a valued `confirmed` review counts only
 * when every machine observation of the key already has that value (so it can
 * never select among conflicting values). Review history is kept; this only
 * governs whether a consumer may use a review's value.
 */
export function reviewValueMayApply(params: {
  reviewStatus: string | null | undefined;
  reviewedValue: unknown;
  machineValues: readonly unknown[];
}): boolean {
  if (params.reviewStatus !== 'confirmed' || params.reviewedValue == null) return false;
  if (params.machineValues.length === 0) return false;
  return params.machineValues.every((value) => sameFactValue(value, params.reviewedValue));
}

/** Value equality across the JSON and display forms a fact value can take. */
export function sameFactValue(left: unknown, right: unknown): boolean {
  if (left == null || right == null) return false;
  const number = (value: unknown) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && /^-?\$?\s?[\d,]+(\.\d+)?$/.test(value.trim())) {
      const parsed = Number(value.trim().replace(/[$,\s]/g, ''));
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  };
  const leftNumber = number(left);
  const rightNumber = number(right);
  if (leftNumber != null || rightNumber != null) return leftNumber != null && leftNumber === rightNumber;
  if (typeof left === 'string' && typeof right === 'string') return left.trim() === right.trim();
  return JSON.stringify(left) === JSON.stringify(right);
}
