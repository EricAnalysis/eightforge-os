import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { forgewingGeneralActivation } from '@/lib/server/ai/forgewingGeneralPolicy';
import {
  extractionInvestigationActivation,
  FORGEWING_CONTENT_CLASSES,
  FORGEWING_WORKFLOWS,
  forgewingWorkflowActivation,
} from '@/lib/server/forgewingGates';
import {
  capabilityActivation,
  COORDINATION_INTENTS,
  getOperatorCapability,
  OPERATOR_CAPABILITIES,
  OPERATOR_CAPABILITY_REGISTRY_VERSION,
  operatorCapabilityRegistryDigest,
  resolveCapabilityAvailability,
  RESOLUTION_PATHWAYS,
  type CoordinationActor,
} from './operatorCapabilityRegistry';

const member: CoordinationActor = { role: 'member', platformOwner: false };
const admin: CoordinationActor = { role: 'admin', platformOwner: false };
const owner: CoordinationActor = { role: 'owner', platformOwner: false };
const platformOwnerMember: CoordinationActor = { role: 'member', platformOwner: true };

/** Every switch any capability could read, all requesting activation. */
const EVERYTHING_REQUESTED = Object.freeze({
  FORGEWING_SHADOW_ENABLED: '1',
  FORGEWING_PROJECT_ASK_ENABLED: '1',
  FORGEWING_CASE_INVESTIGATION_ENABLED: '1',
  FORGEWING_VALUE_READING_ENABLED: '1',
  FORGEWING_WORKFLOW_ASSESSMENT_ENABLED: '1',
  FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED: '1',
  FORGEWING_GENERAL_INVESTIGATION_ENABLED: '1',
  FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED: '1',
});
const NOTHING_REQUESTED = Object.freeze({});

const allInputs = ['project', 'question', 'document', 'resolution_case', 'operator_statement'] as const;

describe('operator capability registry: discovery', () => {
  it('has unique ids, a version, a stable digest and frozen entries', () => {
    const ids = OPERATOR_CAPABILITIES.map((c) => c.capabilityId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(OPERATOR_CAPABILITY_REGISTRY_VERSION).toBe('operator_capability_registry_v1');
    expect(operatorCapabilityRegistryDigest()).toMatch(/^[0-9a-f]{64}$/);
    expect(operatorCapabilityRegistryDigest()).toBe(operatorCapabilityRegistryDigest());
    expect(Object.isFrozen(OPERATOR_CAPABILITIES)).toBe(true);
    for (const capability of OPERATOR_CAPABILITIES) expect(Object.isFrozen(capability)).toBe(true);
  });

  it('uses only known pathways, intents, workflows and content classes', () => {
    for (const c of OPERATOR_CAPABILITIES) {
      for (const p of c.pathways) expect(RESOLUTION_PATHWAYS).toContain(p);
      for (const i of c.intents) expect(COORDINATION_INTENTS).toContain(i);
      for (const k of c.providerContentClasses) expect(FORGEWING_CONTENT_CLASSES).toContain(k);
      if (c.gate.kind === 'workflow') expect(FORGEWING_WORKFLOWS).toContain(c.gate.workflow);
      expect(getOperatorCapability(c.capabilityId)).toBe(c);
    }
  });

  it('keeps platform tools out of every customer pathway and intent', () => {
    for (const c of OPERATOR_CAPABILITIES.filter((entry) => entry.execution === 'platform_only')) {
      expect(c.authorization).toBe('platform_owner');
      expect(c.surface).toBe('platform');
      expect(c.pathways).toEqual([]);
      expect(c.intents).toEqual([]);
    }
  });

  it('lists improvement only as the improvement pathway and only with confirmation', () => {
    const improvementPathway = OPERATOR_CAPABILITIES.filter((c) => c.pathways.includes('propose_improvement'));
    expect(improvementPathway.map((c) => c.capabilityId)).toEqual(['improvement_request']);
    const improvement = getOperatorCapability('improvement_request')!;
    expect(improvement.confirmation).toBe('explicit_operator_confirmation');
    expect(improvement.authorization).toBe('organization_member');
    expect(improvement.pathways).toEqual(['propose_improvement']);
  });

  it('carries no model choice, model list or qualification of its own', () => {
    const serialized = JSON.stringify(OPERATOR_CAPABILITIES).toLowerCase();
    expect(serialized).not.toMatch(/"model|qualified_?models|claude-|sonnet|opus|haiku/);
    const source = readFileSync(join(__dirname, 'operatorCapabilityRegistry.ts'), 'utf8');
    expect(source).not.toMatch(/modelConfig|QUALIFIED_MODELS|resolveForgewingModel|isForgewingModelQualified/);
  });
});

describe('operator capability registry: unknown ids fail closed', () => {
  it.each([['nope'], [''], ['__proto__'], ['toString'], ['constructor'], [null], [undefined], [7], [{ capabilityId: 'project_ask' }]])(
    'rejects %p', (id) => {
      expect(getOperatorCapability(id)).toBeNull();
      expect(resolveCapabilityAvailability(id, { actor: owner, inputs: allInputs, env: EVERYTHING_REQUESTED }))
        .toMatchObject({ status: 'blocked', reason: 'unknown_capability' });
    });
});

describe('operator capability registry: activation comes from the existing gates', () => {
  it.each([[EVERYTHING_REQUESTED], [NOTHING_REQUESTED], [{ FORGEWING_PROJECT_ASK_ENABLED: '1' }]])('matches each gate function', (env) => {
    for (const c of OPERATOR_CAPABILITIES) {
      const expected = c.gate.kind === 'none' ? 'enabled'
        : c.gate.kind === 'workflow' ? forgewingWorkflowActivation(c.gate.workflow, env).activation
          : c.gate.kind === 'extraction_investigation' ? extractionInvestigationActivation(env)
            : c.gate.kind === 'general_investigation' ? forgewingGeneralActivation(env)
              : 'disabled';
      expect(capabilityActivation(c, env)).toBe(expected);
    }
  });

  it('keeps ceiling-disabled capabilities disabled even with every switch on', () => {
    for (const id of ['general_investigation', 'extraction_investigator', 'case_investigation', 'priced_value_reading']) {
      expect(resolveCapabilityAvailability(id, { actor: owner, inputs: allInputs, env: EVERYTHING_REQUESTED }))
        .toMatchObject({ status: 'blocked', reason: 'disabled' });
    }
  });

  it('needs the master gate and the workflow switch for project_ask', () => {
    const ask = (env: Record<string, string>) => resolveCapabilityAvailability('project_ask', { actor: member, env }).status;
    expect(ask({})).toBe('blocked');
    expect(ask({ FORGEWING_PROJECT_ASK_ENABLED: '1' })).toBe('blocked');
    expect(ask({ FORGEWING_SHADOW_ENABLED: '1' })).toBe('blocked');
    expect(ask({ FORGEWING_SHADOW_ENABLED: '1', FORGEWING_PROJECT_ASK_ENABLED: '1' })).toBe('available');
  });

  it('never makes a platform tool available, to anyone, under any switches', () => {
    for (const c of OPERATOR_CAPABILITIES.filter((entry) => entry.execution === 'platform_only')) {
      for (const actor of [member, admin, owner, platformOwnerMember]) {
        expect(resolveCapabilityAvailability(c.capabilityId, { actor, inputs: allInputs, env: EVERYTHING_REQUESTED }))
          .toEqual({ capabilityId: c.capabilityId, status: 'blocked', reason: 'platform_only' });
      }
    }
  });
});

describe('operator capability registry: authorization', () => {
  it('gives every organization member the same access, whatever their stored role (V1 user access policy)', () => {
    const at = (actor: CoordinationActor) =>
      resolveCapabilityAvailability('improvement_request', { actor, inputs: ['project', 'operator_statement'], env: NOTHING_REQUESTED });
    for (const actor of [owner, admin, member, platformOwnerMember, { role: null, platformOwner: false }, { role: 'viewer', platformOwner: false }]) {
      expect(at(actor)).toMatchObject({ capabilityId: 'improvement_request', status: 'available' });
    }
    // No capability is authorized by an organization role.
    for (const c of OPERATOR_CAPABILITIES) expect(['organization_member', 'platform_owner']).toContain(c.authorization);
  });

  it('keeps every capability availability identical across stored roles', () => {
    for (const c of OPERATOR_CAPABILITIES) {
      for (const env of [NOTHING_REQUESTED, EVERYTHING_REQUESTED]) {
        const results = [owner, admin, member, { role: null, platformOwner: false }].map((actor) =>
          resolveCapabilityAvailability(c.capabilityId, { actor, inputs: allInputs, env }));
        for (const r of results) expect(r).toEqual(results[0]);
      }
    }
  });

  it('reports the missing inputs a capability needs', () => {
    expect(resolveCapabilityAvailability('extraction_investigator', { actor: owner, inputs: ['project'], env: NOTHING_REQUESTED }))
      .toMatchObject({ status: 'blocked', reason: 'disabled' });
    expect(resolveCapabilityAvailability('resolution_case_workflow', { actor: member, inputs: [], env: NOTHING_REQUESTED }))
      .toMatchObject({ status: 'blocked', reason: 'missing_input', missingInputs: ['project'] });
  });
});

describe('operator capability registry: availability is not execution authority', () => {
  it('returns only a routing hint that tells the entry point to re-check', () => {
    const result = resolveCapabilityAvailability('operator_guidance', { actor: member, env: NOTHING_REQUESTED });
    expect(result).toEqual({
      capabilityId: 'operator_guidance',
      status: 'available',
      entryPoint: "POST /api/projects/[id]/ask (mode 'operator_guidance')",
      surface: 'chat',
      entryPointRechecks: true,
    });
    expect(Object.keys(result).sort()).toEqual(['capabilityId', 'entryPoint', 'entryPointRechecks', 'status', 'surface']);
  });

  it('has no side effects: no database, provider, network or environment writes', () => {
    const source = readFileSync(join(__dirname, 'operatorCapabilityRegistry.ts'), 'utf8');
    expect(source).not.toMatch(/supabase|getSupabaseAdmin|fetch\(|anthropic|from '@\/lib\/server\/ai\/(?!forgewingGeneralPolicy)/i);
    expect(source).not.toMatch(/process\.env\[[^\]]+\]\s*=/);
  });
});
