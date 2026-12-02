/**
 * Correction continuity on the document page (C-4, C-5; 2026-12-01).
 *
 * A source-bound correction (facts/override) stays effective while the
 * document's source file is the one it was reviewed on, and is held, never
 * silently re-applied, when the source changes (V1 final closure, G-04). This
 * module only describes that state to the operator:
 * - a held correction: why it is held, and whether the existing re-approval
 *   (`reapprove: true` on facts/override, which binds the same value to the
 *   current source in one audited transaction) is available;
 * - a current correction that the machine extraction disagrees with: both
 *   values, labelled, with the correction staying effective (D0: a machine
 *   reading never replaces a reviewed value; it raises the difference);
 * - a duplicate: a new correction equal to the current one changes nothing.
 * It changes no authority rule and decides nothing on its own.
 */

import { deterministicIsoDate } from '@/lib/documentFactOverrides';

export type ContinuityOverrideItem = Readonly<{
  id: string;
  valueJson: unknown;
  valueDisplay: string;
  actionType: 'add' | 'correct';
  isActive: boolean;
  heldSourceBinding?: 'source_changed' | 'unbound' | 'source_unavailable' | null;
}>;

export type ContinuityFact = Readonly<{
  valueType?: string;
  machineValue: unknown;
  machineDisplay: string;
  overrideHistory: readonly ContinuityOverrideItem[];
}>;

export type CorrectionContinuity =
  | { kind: 'none' }
  | {
      kind: 'current';
      correction: ContinuityOverrideItem;
      /** Set when the machine extraction reads a different value. */
      disagreement: null | { machineDisplay: string; correctionDisplay: string; text: string };
    }
  | {
      kind: 'held';
      correction: ContinuityOverrideItem;
      binding: 'source_changed' | 'unbound' | 'source_unavailable';
      canReapprove: boolean;
      text: string;
    };

/** A value reduced for equality: numbers (including "$1,250.00") by value, everything else by trimmed text. */
export function comparableCorrectionValue(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? `n:${value}` : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const numeric = trimmed.replace(/[$,\s]/g, '');
    if (/^-?\d+(\.\d+)?$/.test(numeric)) return `n:${Number(numeric)}`;
    return `s:${trimmed.toLowerCase()}`;
  }
  if (typeof value === 'boolean') return `b:${value}`;
  return `j:${JSON.stringify(value)}`;
}

/**
 * G-7 (2026-12-02): a fact's value reduced for the disagreement check. A date
 * fact is compared by the calendar date it deterministically states, so the
 * machine's "March 1, 2026" equals a correction of "2026-03-01". A date that
 * cannot be read deterministically falls back to text, so a real difference is
 * still raised, never hidden.
 */
export function comparableFactValue(value: unknown, valueType: string | undefined): string | null {
  if (valueType === 'date') {
    const iso = deterministicIsoDate(value);
    if (iso) return `d:${iso}`;
  }
  return comparableCorrectionValue(value);
}

const HELD_TEXT: Record<'source_changed' | 'unbound' | 'source_unavailable', string> = {
  source_changed: 'This correction was recorded on an earlier version of this document\'s source file. The source has changed since, so the correction is held and not applied: Project Truth and the Validator use the machine value, or show the field as unavailable. Check the value against the current source, then re-approve it for this source or record a new value.',
  unbound: 'This correction was recorded before corrections were bound to a source file, so it is held and not applied. Check the value against the current source, then re-approve it for this source or record a new value.',
  source_unavailable: 'This correction is held because the document\'s current source file could not be verified. Reprocess the document; the correction can be re-approved once the source is verified.',
};

export function resolveCorrectionContinuity(fact: ContinuityFact): CorrectionContinuity {
  const active = fact.overrideHistory.find((item) => item.isActive) ?? null;
  if (active) {
    const machine = comparableFactValue(fact.machineValue, fact.valueType);
    const corrected = comparableFactValue(active.valueJson, fact.valueType);
    const machineMissing = machine == null || fact.machineDisplay === 'Missing';
    const disagreement = !machineMissing && corrected != null && machine !== corrected
      ? {
          machineDisplay: fact.machineDisplay,
          correctionDisplay: active.valueDisplay,
          text: `The machine extraction reads ${fact.machineDisplay}; your correction ${active.valueDisplay} stays effective because it was recorded on this same source file. A reprocess never replaces it. If the extraction is right, record a new correction; otherwise no action is needed.`,
        }
      : null;
    return { kind: 'current', correction: active, disagreement };
  }
  const held = fact.overrideHistory.find((item) => item.heldSourceBinding != null) ?? null;
  if (held && held.heldSourceBinding) {
    return {
      kind: 'held',
      correction: held,
      binding: held.heldSourceBinding,
      canReapprove: held.heldSourceBinding !== 'source_unavailable',
      text: HELD_TEXT[held.heldSourceBinding],
    };
  }
  return { kind: 'none' };
}

/** True when saving `value` would only repeat the current, applied correction. */
export function duplicatesCurrentCorrection(continuity: CorrectionContinuity, value: unknown): boolean {
  if (continuity.kind !== 'current') return false;
  const next = comparableCorrectionValue(value);
  return next != null && next === comparableCorrectionValue(continuity.correction.valueJson);
}
