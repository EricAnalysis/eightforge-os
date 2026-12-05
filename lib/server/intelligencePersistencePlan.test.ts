import { describe, expect, it } from 'vitest';
import type { IntelligenceDecisionInsert, IntelligenceTaskInsert } from '@/lib/server/intelligenceAdapter';
import {
  planIntelligenceDecisionPersistence,
  planIntelligenceTaskPersistence,
  type ExistingIntelligenceDecision,
  type ExistingIntelligenceTask,
} from '@/lib/server/intelligencePersistencePlan';

const NOW = '2026-11-10T12:00:00.000Z';

function decision(overrides: Partial<IntelligenceDecisionInsert> = {}): IntelligenceDecisionInsert {
  return {
    local_id: 'd-local', identity_key: 'd-key', decision_type: 'contract_review',
    title: 'Review contract', summary: null, severity: 'medium', lifecycle_status: 'open',
    confidence: null, source: 'deterministic', details: { identity_key: 'd-key' },
    ...overrides,
  };
}

function existingDecision(overrides: Partial<ExistingIntelligenceDecision> = {}): ExistingIntelligenceDecision {
  return {
    id: 'd-1', decision_type: 'contract_review', status: 'open',
    assigned_to: null, assigned_at: null, due_at: null,
    details: { identity_key: 'd-key' }, ...overrides,
  };
}

function task(overrides: Partial<IntelligenceTaskInsert> = {}): IntelligenceTaskInsert {
  return {
    local_id: 't-local', identity_key: 't-key', related_decision_local_id: 'd-local',
    related_decision_identity_key: 'd-key', task_type: 'contract_review', title: 'Review contract',
    description: null, priority: 'medium', lifecycle_status: 'open', source: 'system',
    source_metadata: {}, details: { identity_key: 't-key' }, ...overrides,
  };
}

function existingTask(overrides: Partial<ExistingIntelligenceTask> = {}): ExistingIntelligenceTask {
  return {
    id: 't-1', task_type: 'contract_review', status: 'open',
    assigned_to: null, assigned_at: null, due_at: null,
    details: { identity_key: 't-key' }, ...overrides,
  };
}

describe('canonical intelligence persistence plans', () => {
  it('matches identity while preserving the human-controlled decision lifecycle fields', () => {
    const row = existingDecision({ status: 'in_review', assigned_to: 'operator-1' });
    const [operation] = planIntelligenceDecisionPersistence({
      incoming: [decision()], existing: [row], allowLegacyTypeFallback: false, now: NOW,
    });
    expect(operation).toMatchObject({ kind: 'update', existing: row });
    expect(operation).not.toHaveProperty('status');
    expect(operation).not.toHaveProperty('assigned_to');
    expect(operation).toHaveProperty('expectedStateSha256');
  });

  it('uses the legacy type fallback only for a unique incoming and existing pair', () => {
    const old = existingDecision({ details: {} });
    const single = planIntelligenceDecisionPersistence({
      incoming: [decision()], existing: [old], allowLegacyTypeFallback: true, now: NOW,
    });
    expect(single.map((operation) => operation.kind)).toEqual(['update']);
    const ambiguous = planIntelligenceDecisionPersistence({
      incoming: [decision(), decision({ local_id: 'd-2', identity_key: 'd-2' })],
      existing: [old], allowLegacyTypeFallback: true, now: NOW,
    });
    expect(ambiguous.map((operation) => operation.kind)).toEqual(['insert', 'insert', 'retire']);
  });

  it('preserves unmatched human decisions and retires, never deletes, untouched generated decisions', () => {
    const human = existingDecision({ id: 'human', assigned_to: 'operator-1', details: { identity_key: 'old' } });
    const generated = existingDecision({ id: 'generated', details: { identity_key: 'older' } });
    const archived = existingDecision({ id: 'archived', details: { superseded_at: '2026-10-01T00:00:00Z' } });
    const plan = planIntelligenceDecisionPersistence({
      incoming: [], existing: [human, generated, archived], allowLegacyTypeFallback: false, now: NOW,
    });
    expect(plan.map((operation) => operation.kind)).toEqual(['preserve', 'retire', 'already_superseded']);
    expect(plan[0]).toMatchObject({ kind: 'preserve', details: { identity_key: 'old', superseded_at: NOW } });
    expect(human.details).toEqual({ identity_key: 'old' });
  });

  it('honors a human closure of unchanged circumstances and asks again when they change', () => {
    const closed = existingDecision({ status: 'dismissed', details: { identity_key: 'd-key', observed_value: 1 } });
    const plan = (observed: number) => planIntelligenceDecisionPersistence({
      incoming: [decision({ details: { identity_key: 'd-key', observed_value: observed } })],
      existing: [closed], allowLegacyTypeFallback: false, now: NOW, humanClosedIds: new Set([closed.id]),
    });
    expect(plan(1).map((operation) => operation.kind)).toEqual(['honor']);
    expect(plan(2)[0]).toMatchObject({ kind: 'insert', recurrenceOf: { humanClosed: true } });
    expect(plan(2)[1]).toMatchObject({ kind: 'preserve' });
  });

  it('hashes observed decision state independently of JSON key order and detects human changes', () => {
    const a = existingDecision({ details: { identity_key: 'd-key', nested: { b: 2, a: 1 } } });
    const b = existingDecision({ details: { nested: { a: 1, b: 2 }, identity_key: 'd-key' } });
    const c = existingDecision({ ...b, due_at: '2026-12-01T00:00:00Z' });
    const plan = (row: ExistingIntelligenceDecision) => planIntelligenceDecisionPersistence({
      incoming: [decision()], existing: [row], allowLegacyTypeFallback: false, now: NOW,
    })[0];
    const expectedHash = (row: ExistingIntelligenceDecision): string => {
      const operation = plan(row);
      expect(operation.kind).toBe('update');
      if (operation.kind !== 'update') throw new Error('Expected matched decision');
      return operation.expectedStateSha256;
    };
    expect(expectedHash(a)).toBe(expectedHash(b));
    expect(expectedHash(a)).not.toBe(expectedHash(c));
  });

  it('keeps task decision references local until execution and preserves assigned tasks', () => {
    const row = existingTask({ status: 'blocked', assigned_to: 'operator-1' });
    const [matched] = planIntelligenceTaskPersistence({
      incoming: [task()], existing: [row], allowLegacyTypeFallback: false, now: NOW,
    });
    expect(matched).toMatchObject({ kind: 'update', incoming: { related_decision_local_id: 'd-local' }, existing: row });
    const [preserved] = planIntelligenceTaskPersistence({
      incoming: [], existing: [row], allowLegacyTypeFallback: false, now: NOW,
    });
    expect(preserved).toMatchObject({ kind: 'preserve', details: { superseded_at: NOW } });
    expect(row.status).toBe('blocked');
    expect(row.assigned_to).toBe('operator-1');
  });

  it('does not reuse a superseded task or change an unmatched open task into a human task', () => {
    const old = existingTask({ details: { identity_key: 't-key', superseded_at: '2026-10-01T00:00:00Z' } });
    const plan = planIntelligenceTaskPersistence({
      incoming: [task()], existing: [old], allowLegacyTypeFallback: true, now: NOW,
    });
    expect(plan.map((operation) => operation.kind)).toEqual(['insert', 'already_superseded']);
  });
});
