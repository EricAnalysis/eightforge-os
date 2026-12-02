import { describe, expect, it } from 'vitest';
import { A2AuthorityUnavailable } from '@/lib/server/guardedA2FactRead';
import { operatorAdmissionGap, operatorAdmitsUnavailableDocument, type GuardedWithheldState } from '@/lib/validator/projectValidator';
import { pausedValidationActionText } from '@/lib/validator/pausedValidationGuidance';

// V1 D-4 (owner decision 2026-11-28): a required document whose own evidence is
// pending review or partially verified is admitted to the strict Validator only
// when the operator's current corrections cover every field its current
// generation withholds, at the same publication and generation the strict read
// refused. Everything else stays held (fail closed).
const pinned = { publicationId: 'pub-1', generationId: 'gen-1' };
const refusal = (status: string, pin: typeof pinned | null = pinned) => new A2AuthorityUnavailable('doc-1', status, pin);
const withheld = (status: string, keys: string[], extra: Partial<GuardedWithheldState> = {}): GuardedWithheldState => ({
  status, publicationId: 'pub-1', generationId: 'gen-1', withheldFieldKeys: keys, ...extra,
});
const admits = (r: A2AuthorityUnavailable, w: GuardedWithheldState | undefined, keys: string[]) =>
  operatorAdmitsUnavailableDocument({ refusal: r, withheld: w, currentCorrectionFieldKeys: keys });

describe('operator admission of a held governing document (D-4)', () => {
  it('admits a pending contract whose only withheld field is the corrected ceiling (s1)', () => {
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', ['nte_amount']), ['nte_amount'])).toBe(true);
  });
  it('a correction stored under the UI ceiling key covers a withheld nte_amount (S1 rule)', () => {
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', ['nte_amount']), ['contract_ceiling'])).toBe(true);
  });
  it('admits a pending contract that withholds nothing once the operator adds the missing ceiling (s3)', () => {
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', []), ['nte_amount'])).toBe(true);
  });
  it('does not admit an empty withheld inventory on an unrelated correction', () => {
    const r = refusal('pending_evidence_review');
    const w = withheld('pending_evidence_review', []);
    for (const key of ['project_code', 'invoice_number', 'owner_name', 'rate_schedule_present']) {
      expect(admits(r, w, [key])).toBe(false);
    }
    // Missing contract dates remain an operator resolution path, without
    // promoting an unverified date from the machine extraction.
    expect(admits(r, w, ['contract_date'])).toBe(true);
    expect(admits(r, w, ['effective_date'])).toBe(true);
  });
  it('an unrelated correction cannot cover an unverified ceiling or date', () => {
    const r = refusal('pending_evidence_review');
    expect(admits(r, withheld('pending_evidence_review', ['nte_amount']), ['contract_date'])).toBe(false);
    expect(admits(r, withheld('pending_evidence_review', ['contract_date']), ['nte_amount'])).toBe(false);
    expect(admits(r, withheld('pending_evidence_review', ['contract_date']), ['project_code'])).toBe(false);
  });
  it('admits a partial amendment only when every withheld field is corrected', () => {
    const state = withheld('evidence_qualified_partial', ['nte_amount', 'project_code']);
    expect(admits(refusal('evidence_qualified_partial'), state, ['nte_amount'])).toBe(false);
    expect(admits(refusal('evidence_qualified_partial'), state, ['nte_amount', 'project_code'])).toBe(true);
  });
  it('never admits without a current correction', () => {
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', []), [])).toBe(false);
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', ['nte_amount']), [])).toBe(false);
  });
  it('a correction on another field does not cover a withheld ceiling', () => {
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', ['nte_amount']), ['project_code'])).toBe(false);
  });
  it('two current ceiling corrections are ambiguous and admit nothing', () => {
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', ['nte_amount']),
      ['nte_amount', 'contract_ceiling'])).toBe(false);
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', []),
      ['nte_amount', 'contract_ceiling'])).toBe(false);
  });
  it('a conflicting ceiling correction cannot be hidden by a date correction', () => {
    expect(admits(refusal('pending_evidence_review'), withheld('pending_evidence_review', []),
      ['nte_amount', 'contract_ceiling', 'contract_date'])).toBe(false);
  });
  it('never admits lost or unread evidence, whatever the corrections', () => {
    for (const status of ['stale', 'failed', 'uninitialized', 'read_failed', 'not_configured', 'document_unavailable', 'inconsistent']) {
      expect(admits(refusal(status), withheld(status, []), ['nte_amount'])).toBe(false);
    }
  });
  it('binds to the refused publication, generation and status', () => {
    const r = refusal('pending_evidence_review');
    expect(admits(r, withheld('pending_evidence_review', [], { generationId: 'gen-2' }), ['nte_amount'])).toBe(false);
    expect(admits(r, withheld('pending_evidence_review', [], { publicationId: 'pub-2' }), ['nte_amount'])).toBe(false);
    expect(admits(r, withheld('evidence_qualified_partial', []), ['nte_amount'])).toBe(false);
    expect(admits(refusal('pending_evidence_review', null), withheld('pending_evidence_review', []), ['nte_amount'])).toBe(false);
    expect(admits(refusal('pending_evidence_review', { publicationId: 'pub-1', generationId: null as unknown as string }),
      withheld('pending_evidence_review', [], { generationId: null }), ['nte_amount'])).toBe(false);
  });
  it('a missing withheld read admits nothing', () => {
    expect(admits(refusal('pending_evidence_review'), undefined, ['nte_amount'])).toBe(false);
  });
});

describe('what the operator still has to correct (D-4)', () => {
  const gap = (r: A2AuthorityUnavailable, w: GuardedWithheldState | undefined, keys: string[]) =>
    operatorAdmissionGap({ refusal: r, withheld: w, currentCorrectionFieldKeys: keys });
  it('names the withheld ceiling once, under its correction key', () => {
    expect(gap(refusal('pending_evidence_review'), withheld('pending_evidence_review', ['contract_ceiling', 'nte_amount']), []))
      .toEqual(['nte_amount']);
  });
  it('names every uncovered withheld field, sorted', () => {
    expect(gap(refusal('evidence_qualified_partial'), withheld('evidence_qualified_partial', ['project_code', 'nte_amount', 'effective_date']),
      ['effective_date'])).toEqual(['nte_amount', 'project_code']);
  });
  it('asks for one new ceiling correction when two conflict', () => {
    expect(gap(refusal('pending_evidence_review'), withheld('pending_evidence_review', []), ['nte_amount', 'contract_ceiling']))
      .toEqual(['nte_amount']);
  });
  it('an empty gap with no correction yet means any one verifiable correction', () => {
    expect(gap(refusal('pending_evidence_review'), withheld('pending_evidence_review', []), [])).toEqual([]);
  });
  it('is null whenever corrections cannot admit the document', () => {
    expect(gap(refusal('stale'), withheld('stale', []), [])).toBeNull();
    expect(gap(refusal('pending_evidence_review'), undefined, [])).toBeNull();
    expect(gap(refusal('pending_evidence_review'), withheld('pending_evidence_review', [], { generationId: 'gen-2' }), [])).toBeNull();
  });
});

describe('paused validation action text (D-4)', () => {
  it('names the fields to correct when corrections can release the run', () => {
    expect(pausedValidationActionText(['nte_amount', 'project_code'])).toBe(
      'On this document, use Correct value (or Add value) on each of these facts: contract ceiling (NTE), project code, then revalidate. '
      + 'Enter only values this source states. If it does not state one of them, use Confirm missing on that fact '
      + 'instead of entering a value: validation then runs without it, and every check that needs it stays unresolved until a '
      + 'document that states it is added. '
      + 'If it does not govern this project, mark it superseded in Document precedence or remove it from the project.');
  });
  it('names the admissible authority facts when nothing specific is withheld', () => {
    expect(pausedValidationActionText([])).toMatch(/^On this document, use Correct value \(or Add value\) on a missing contract ceiling or contract date you can verify/);
  });
  it('C-1: names the document page correction buttons, never "Override" (which is the precedence control)', () => {
    for (const text of [pausedValidationActionText(['nte_amount']), pausedValidationActionText([])]) {
      expect(text).toMatch(/Correct value/);
      expect(text).not.toMatch(/\bOverride\b/);
    }
  });
  it('never offers a correction when one cannot release the run', () => {
    const text = pausedValidationActionText(null);
    expect(text).toMatch(/^Reprocess the document\./);
    expect(text).toMatch(/A correction alone does not release this document\./);
  });
});

// D-1 field resolution (2026-12-01): the browser-accepted MSA withheld
// contract_date, contractor_name_source, effective_date, executed_date,
// expiration_date, insurance_requirements, owner_name and vendor_name.
describe('D-1: every withheld field resolves to a field an operator can correct', () => {
  const msa = ['contract_date', 'contractor_name_source', 'effective_date', 'executed_date', 'expiration_date',
    'insurance_requirements', 'owner_name', 'vendor_name'];
  const gap = (keys: string[], withheldKeys = msa) => operatorAdmissionGap({
    refusal: refusal('evidence_qualified_partial'),
    withheld: withheld('evidence_qualified_partial', withheldKeys),
    currentCorrectionFieldKeys: keys,
  });

  it('names the contractor once, by its business field, never the provenance flag', () => {
    expect(gap([])).toEqual(['contract_date', 'contractor_name', 'effective_date', 'executed_date', 'expiration_date',
      'insurance_requirements', 'owner_name']);
  });
  it('a contractor correction (saved from the Contractor fact) covers vendor_name and its provenance', () => {
    expect(gap(['contractor_name'], ['vendor_name', 'contractor_name_source'])).toEqual([]);
    // The route keeps one active correction across these alias keys; either key covers it.
    expect(gap(['vendor_name'], ['vendor_name', 'contractor_name_source'])).toEqual([]);
  });
  it('the provenance flag alone is never satisfied by an unrelated correction', () => {
    expect(gap(['owner_name'], ['contractor_name_source'])).toEqual(['contractor_name']);
  });
  it('keeps contract, effective, executed and expiration dates distinct', () => {
    expect(gap(['executed_date'], ['contract_date', 'effective_date', 'executed_date']))
      .toEqual(['contract_date', 'effective_date']);
    expect(gap(['effective_date'], ['contract_date', 'effective_date', 'executed_date']))
      .toEqual(['contract_date', 'executed_date']);
  });
  it('admits the MSA only when every business field has a current correction', () => {
    const all = ['contract_date', 'contractor_name', 'effective_date', 'executed_date', 'expiration_date',
      'insurance_requirements', 'owner_name'];
    expect(gap(all)).toEqual([]);
    expect(admits(refusal('evidence_qualified_partial'), withheld('evidence_qualified_partial', msa), all)).toBe(true);
    expect(admits(refusal('evidence_qualified_partial'), withheld('evidence_qualified_partial', msa),
      all.filter((key) => key !== 'effective_date'))).toBe(false);
  });
  it('still binds to the refused publication and generation', () => {
    expect(operatorAdmissionGap({ refusal: refusal('evidence_qualified_partial'),
      withheld: withheld('evidence_qualified_partial', msa, { publicationId: 'pub-2' }),
      currentCorrectionFieldKeys: ['contractor_name'] })).toBeNull();
  });
});
