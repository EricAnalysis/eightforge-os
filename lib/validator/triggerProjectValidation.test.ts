import assert from 'node:assert/strict';
import { describe, it, vi } from 'vitest';

vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: vi.fn(),
}));

import {
  buildEffectiveValidationInputDigest,
  buildValidationInputsSnapshotHash,
  loadProjectValidationPhase,
  shouldSkipUnchangedValidationInputs,
  validationTriggerFailure,
} from '@/lib/validator/triggerProjectValidation';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { A2AuthorityUnavailable } from '@/lib/server/guardedA2FactRead';
import type { ProjectValidatorInput } from '@/lib/validator/shared';

function effectiveInput(overrides: Record<string, unknown> = {}): ProjectValidatorInput {
  return {
    allFacts: [{ id: 'fact-1', document_id: 'doc-1', key: 'eligibility',
      value: 'approved', source: 'normalized_row', field_type: 'text', evidence: [] }],
    transactionData: { datasets: [], rows: [{ id: 'row-1', document_id: 'doc-1',
      source_sheet_name: 'Tickets', source_row_number: 2,
      record_json: { transaction_number: 'TX-1', eligibility: 'Eligible' },
      created_at: '2026-11-01T00:00:00Z' }] },
    mobileTickets: [], loadTickets: [], invoices: [], invoiceLines: [],
    factLookups: { rateScheduleItems: [] }, ruleStateByRuleId: new Map(),
    projectTruthAuthority: { authorityMode: 'canonical', assemblyStatus: 'assembled',
      registryDigest: 'generation-1', sourceArtifactSnapshotDigest: 'artifact-1',
      validatorProjection: { coverage: { transaction: 'governed' } } },
    ...overrides,
  } as unknown as ProjectValidatorInput;
}

function effectiveSnapshotHash(input: ProjectValidatorInput): string {
  return buildValidationInputsSnapshotHash({
    ticketCount: 1, factCount: 1, documentSnapshots: [],
    precedenceFingerprint: 'precedence-1', validationPhase: 'billing_review',
    effectiveInputsDigest: buildEffectiveValidationInputDigest(input),
  });
}

function configureValidationPhaseQuery(result: {
  data: { validation_phase?: string | null } | null;
  error: { code?: string | null; message?: string | null } | null;
}) {
  const maybeSingle = vi.fn().mockResolvedValue(result);
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn((_columns: string) => ({ eq }));
  const from = vi.fn(() => ({ select }));
  vi.mocked(getSupabaseAdmin).mockReturnValue({ from } as never);
  return { from, select };
}

describe('validation trigger input fingerprint', () => {
  it('returns the responsible document and exact A2 state when validation is refused', () => {
    assert.deepEqual(validationTriggerFailure(new A2AuthorityUnavailable('amendment-2', 'evidence_qualified_partial')), {
      status: 'failed',
      error: 'A2 authority for document amendment-2 is evidence_qualified_partial',
      authorityFailure: { documentId: 'amendment-2', authorityStatus: 'evidence_qualified_partial' },
    });
    // V1 D-4: a refusal that corrections could release carries the fields to correct.
    assert.deepEqual(validationTriggerFailure(new A2AuthorityUnavailable('contract-1', 'pending_evidence_review',
      { publicationId: 'p', generationId: 'g' }, ['nte_amount'])), {
      status: 'failed',
      error: 'A2 authority for document contract-1 is pending_evidence_review',
      authorityFailure: { documentId: 'contract-1', authorityStatus: 'pending_evidence_review', correctableFieldKeys: ['nte_amount'] },
    });
    assert.deepEqual(validationTriggerFailure(new Error('database unavailable')), {
      status: 'failed', error: 'database unavailable',
    });
  });
  it('changes for a same-count governed fact value change', () => {
    const before = effectiveInput();
    const after = effectiveInput({ allFacts: [{ ...before.allFacts[0], value: 'withheld' }] });
    assert.notEqual(effectiveSnapshotHash(before), effectiveSnapshotHash(after));
  });

  it('changes for same-count transaction eligibility', () => {
    const before = effectiveInput();
    const after = effectiveInput({ transactionData: { datasets: [], rows: [{
      ...before.transactionData!.rows[0],
      record_json: { transaction_number: 'TX-1', eligibility: 'Ineligible' },
    }] } });
    assert.notEqual(effectiveSnapshotHash(before), effectiveSnapshotHash(after));
  });

  it('changes when the resolved authoritative generation changes', () => {
    const before = effectiveInput();
    const after = effectiveInput({ projectTruthAuthority: {
      ...before.projectTruthAuthority, registryDigest: 'generation-2',
    } });
    assert.notEqual(effectiveSnapshotHash(before), effectiveSnapshotHash(after));
  });

  it('stays stable for identical effective inputs despite row order and write timestamps', () => {
    const first = effectiveInput({ mobileTickets: [
      { id: 'ticket-b', quantity: 2, updated_at: '2026-11-01T00:00:00Z' },
      { id: 'ticket-a', quantity: 1, updated_at: '2026-11-01T00:00:00Z' },
    ] });
    const second = effectiveInput({ mobileTickets: [
      { id: 'ticket-a', quantity: 1, updated_at: '2026-11-02T00:00:00Z' },
      { id: 'ticket-b', quantity: 2, updated_at: '2026-11-02T00:00:00Z' },
    ] });
    assert.equal(effectiveSnapshotHash(first), effectiveSnapshotHash(second));
  });

  it('skips a repeat after the same operator decision and reruns when its value changes', () => {
    const decision = { id: 'review-1', document_id: 'doc-1', key: 'eligibility',
      value: 'approved', source: 'human_review', field_type: 'text', evidence: [] };
    const completed = effectiveSnapshotHash(effectiveInput({ allFacts: [decision] }));
    const repeated = effectiveSnapshotHash(effectiveInput({ allFacts: [{ ...decision }] }));
    const changed = effectiveSnapshotHash(effectiveInput({ allFacts: [{ ...decision, value: 'withheld' }] }));
    assert.equal(shouldSkipUnchangedValidationInputs({
      lastCompletedSnapshotHash: completed, inputsSnapshotHash: repeated,
    }), true);
    assert.equal(shouldSkipUnchangedValidationInputs({
      lastCompletedSnapshotHash: completed, inputsSnapshotHash: changed,
    }), false);
  });

  it('reads the persisted validation phase into the trigger fingerprint inputs', async () => {
    const query = configureValidationPhaseQuery({
      data: { validation_phase: 'billing_review' },
      error: null,
    });

    assert.equal(await loadProjectValidationPhase('project-1'), 'billing_review');
    assert.equal(query.from.mock.calls.length, 1);
    assert.deepEqual(query.select.mock.calls[0], ['validation_phase']);
  });

  it('surfaces a validation phase query error without synthesizing contract_setup', async () => {
    const query = configureValidationPhaseQuery({
      data: null,
      error: {
        code: '42703',
        message: 'column projects.validation_phase does not exist',
      },
    });

    await assert.rejects(
      () => loadProjectValidationPhase('project-1'),
      /Failed to load project validation phase: column projects\.validation_phase does not exist/,
    );
    assert.equal(query.from.mock.calls.length, 1);
    assert.equal(query.select.mock.calls.length, 1);
  });

  it('changes when a contract reprocess updates persisted contract rate rows', () => {
    const before = buildValidationInputsSnapshotHash({
      ticketCount: 10,
      factCount: 5,
      precedenceFingerprint: 'precedence-1',
      validationPhase: 'billing_review',
      documentSnapshots: [
        {
          id: 'contract-doc',
          processed_at: '2026-05-26T14:38:00.000Z',
          intelligence_trace: {
            contract_analysis: {
              pricing_model: {
                rate_schedule_present: { value: true },
              },
              rate_schedule_rows: [
                {
                  row_id: 'exhibit_a_table:row-1a',
                  description: 'from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles',
                  unit: 'Cubic Yard',
                  rate: 19.8,
                  page: 8,
                  source_kind: 'exhibit_a_table',
                },
              ],
            },
          },
        },
      ],
    });

    const after = buildValidationInputsSnapshotHash({
      ticketCount: 10,
      factCount: 5,
      precedenceFingerprint: 'precedence-1',
      validationPhase: 'billing_review',
      documentSnapshots: [
        {
          id: 'contract-doc',
          processed_at: '2026-05-27T17:08:00.000Z',
          intelligence_trace: {
            contract_analysis: {
              pricing_model: {
                rate_schedule_present: { value: true },
              },
              rate_schedule_rows: [
                {
                  row_id: 'exhibit_a_table:row-1a',
                  description: 'from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles',
                  unit: 'Cubic Yard',
                  rate: 6.9,
                  page: 8,
                  source_kind: 'exhibit_a_table',
                },
                {
                  row_id: 'exhibit_a_text_recovery:vegetative-rural-0-15-13-50',
                  description: 'from Rural Areas ROW to DMS 0 to 15 Miles',
                  unit: 'Cubic Yard',
                  rate: 13.5,
                  page: 8,
                  source_kind: 'exhibit_a_text_recovery',
                },
              ],
            },
          },
        },
      ],
    });

    assert.notEqual(after, before);
  });

  it('changes when authored-value correction provenance changes without a value change', () => {
    const snapshot = (authoredValueCorrection: boolean) =>
      buildValidationInputsSnapshotHash({
        ticketCount: 10,
        factCount: 5,
        precedenceFingerprint: 'precedence-1',
        validationPhase: 'billing_review',
        documentSnapshots: [
          {
            id: 'contract-doc',
            processed_at: '2026-05-27T17:08:00.000Z',
            intelligence_trace: {
              contract_analysis: {
                pricing_model: {
                  rate_schedule_present: { value: true },
                },
                rate_schedule_rows: [
                  {
                    row_id: 'exhibit_a_table:row-1a',
                    description: 'from Rural Areas ROW to DMS 0 to 15 Miles',
                    unit: 'Cubic Yard',
                    rate: 13.5,
                    page: 8,
                    source_kind: 'exhibit_a_table',
                    authoredValueCorrection,
                  },
                ],
              },
            },
          },
        ],
      });

    assert.notEqual(snapshot(true), snapshot(false));
  });

  it('does not skip unchanged inputs when a manual operator trigger is forced', () => {
    assert.equal(
      shouldSkipUnchangedValidationInputs({
        lastCompletedSnapshotHash: 'same-hash',
        inputsSnapshotHash: 'same-hash',
      }),
      true,
    );
    assert.equal(
      shouldSkipUnchangedValidationInputs({
        lastCompletedSnapshotHash: 'same-hash',
        inputsSnapshotHash: 'same-hash',
        force: true,
      }),
      false,
    );
  });
});
