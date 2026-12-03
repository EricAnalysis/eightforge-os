import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CoordinationActor } from './operatorCapabilityRegistry';
import { operatorCapabilityRegistryDigest } from './operatorCapabilityRegistry';
import {
  classifyImprovementStatement,
  isAuthorityRequest,
  RESOLUTION_SITUATIONS,
  selectResolutionPathway,
  selectionEvidenceFromAssessment,
  type SelectionEvidence,
} from './operatorResolutionSelector';

const member: CoordinationActor = { role: 'member', platformOwner: false };
const admin: CoordinationActor = { role: 'admin', platformOwner: false };
const platformOwnerMember: CoordinationActor = { role: 'member', platformOwner: true };
const OFF = Object.freeze({});
const ASK_ON = Object.freeze({ FORGEWING_SHADOW_ENABLED: '1', FORGEWING_PROJECT_ASK_ENABLED: '1' });
const EVERYTHING = Object.freeze({
  ...ASK_ON,
  FORGEWING_CASE_INVESTIGATION_ENABLED: '1', FORGEWING_VALUE_READING_ENABLED: '1',
  FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED: '1', FORGEWING_GENERAL_INVESTIGATION_ENABLED: '1',
});

const evidence = (overrides: Partial<SelectionEvidence>): SelectionEvidence => ({
  projectState: 'findings_open', primaryState: 'source_missing', nextSteps: [], ...overrides,
});

describe('improvement statement classification', () => {
  it.each([
    ['This is a bug in the rate table', 'suspected_system_defect'],
    ['The extraction keeps misreading the unit price', 'suspected_system_defect'],
    ['Investigate doesn’t work on this invoice', 'suspected_system_defect'],
    ['I want to report a problem with this document', 'suspected_system_defect'],
    ['It would be great if EightForge could read stamped change orders', 'potential_capability_request'],
    ['EightForge should support Excel ticket exports with merged headers', 'potential_capability_request'],
    ["There's no way to compare two invoices side by side", 'potential_capability_request'],
  ])('%s → %s', (statement, kind) => expect(classifyImprovementStatement(statement)).toBe(kind));

  it.each([
    "What's missing on this project?",
    'Why is this invoice flagged as wrong?',
    'Please add the invoice to the project',
    'What should I do next?',
    'How many tickets are on this project?',
  ])('does not read an ordinary question as an improvement: %s', (statement) => {
    expect(classifyImprovementStatement(statement)).toBeNull();
  });

  it('recognizes requests to change records', () => {
    expect(isAuthorityRequest('Approve this invoice')).toBe(true);
    expect(isAuthorityRequest('please upload the contract for me')).toBe(true);
    expect(isAuthorityRequest('Can you override the rate?')).toBe(true);
    expect(isAuthorityRequest('Why was the invoice not approved?')).toBe(false);
  });
});

describe('pathway order', () => {
  it('answers a contract ceiling question from evidence first', () => {
    const s = selectResolutionPathway({ statement: 'What is the contract NTE?', contractCeilingQuestion: true, actor: member, env: OFF });
    expect(s).toMatchObject({ action: 'invoke', pathway: 'answer_from_evidence', capabilityId: 'contract_ceiling_answer', situation: 'answerable', improvement: null });
  });

  it('routes the guidance intents to evidence-first guidance before any read', () => {
    for (const statement of ["What's missing?", 'What document do I need?', 'Why is this flagged?', 'What should I do next?']) {
      const s = selectResolutionPathway({ statement, actor: member, env: OFF });
      expect(s).toMatchObject({ action: 'invoke', capabilityId: 'operator_guidance', pathway: 'answer_from_evidence', improvement: null });
    }
  });

  it('uses the read-only explanation for other questions only when it is on', () => {
    const on = selectResolutionPathway({ statement: 'Summarize the haul tickets for March', actor: member, env: ASK_ON });
    expect(on).toMatchObject({ action: 'invoke', capabilityId: 'project_ask', situation: 'answerable' });
    const off = selectResolutionPathway({ statement: 'Summarize the haul tickets for March', actor: member, env: OFF });
    expect(off).toMatchObject({ action: 'clarify', situation: 'capability_disabled', capabilityId: 'project_ask', blockedReason: 'disabled', improvement: null });
  });

  it('never makes an improvement the default', () => {
    const statements = ['Summarize the haul tickets for March', "What's missing?", 'Why is this flagged?', 'hello'];
    for (const statement of statements) {
      for (const env of [OFF, EVERYTHING]) {
        for (const actor of [member, admin]) {
          const s = selectResolutionPathway({ statement, actor, env });
          expect(s.pathway).not.toBe('propose_improvement');
          expect(s.improvement).toBeNull();
        }
      }
    }
  });

  it('points requests to change records at the workflow, never acting', () => {
    const s = selectResolutionPathway({ statement: 'Approve this invoice', actor: admin, env: EVERYTHING });
    expect(s).toMatchObject({ situation: 'unsupported_request', action: 'invoke', pathway: 'guide_workflow',
      capabilityId: 'resolution_case_workflow', blockedReason: 'changes_are_made_in_the_workflow' });
  });
});

describe('improvement pathway', () => {
  it('offers the report to any member who explicitly reports a defect', () => {
    const s = selectResolutionPathway({ statement: 'This is a bug: the unit price is read as the total', actor: admin, env: OFF });
    expect(s).toMatchObject({ action: 'invoke', pathway: 'propose_improvement', capabilityId: 'improvement_request',
      situation: 'suspected_system_defect', intent: 'improvement_report' });
    expect(s.improvement).toMatchObject({ kind: 'suspected_system_defect', availability: 'available' });
  });

  it('separates a capability request from a defect', () => {
    const s = selectResolutionPathway({ statement: 'EightForge should support scanned weight tickets', actor: admin, env: OFF });
    expect(s).toMatchObject({ situation: 'potential_capability_request', pathway: 'propose_improvement' });
  });

  it('offers a member exactly what it offers an admin (V1 user access policy), and still sends nothing unconfirmed', () => {
    const asMember = selectResolutionPathway({ statement: 'This is a bug in the rate table', actor: member, env: EVERYTHING });
    const asAdmin = selectResolutionPathway({ statement: 'This is a bug in the rate table', actor: admin, env: EVERYTHING });
    expect(asMember).toEqual(asAdmin);
    expect(asMember).toMatchObject({ action: 'invoke', pathway: 'propose_improvement', capabilityId: 'improvement_request' });
    expect(asMember.nextAction).toMatch(/confirm it before anything is sent/);
    expect(JSON.stringify(asMember)).not.toMatch(/owner or admin/);
  });

  it('answers from evidence first when a report also asks a guidance question', () => {
    const s = selectResolutionPathway({ statement: 'Why is this flagged? I think it is a bug', actor: admin, env: OFF });
    expect(s).toMatchObject({ capabilityId: 'operator_guidance', pathway: 'answer_from_evidence' });
    expect(s.improvement).toMatchObject({ kind: 'suspected_system_defect', availability: 'available' });
  });
});

describe('stage 2: the evidence decides the situation', () => {
  const at = (ev: SelectionEvidence, extra: Partial<Parameters<typeof selectResolutionPathway>[0]> = {}) =>
    selectResolutionPathway({ statement: "What's missing?", actor: member, env: OFF, evidence: ev, ...extra });

  it.each([
    [evidence({ primaryState: 'source_missing' }), 'evidence_missing', 'request_information'],
    [evidence({ primaryState: 'source_present_relationship_unresolved' }), 'evidence_conflicting', 'guide_workflow'],
    [evidence({ primaryState: 'source_present' }), 'human_resolvable', 'human_judgment'],
    [evidence({ primaryState: 'not_a_source_gap' }), 'human_resolvable', 'human_judgment'],
    [evidence({ primaryState: 'source_present_unread' }), 'evidence_incomplete', 'inspect_evidence'],
    [evidence({ primaryState: 'evidence_unavailable' }), 'evidence_incomplete', 'human_judgment'],
    [evidence({ projectState: 'validation_not_run', primaryState: null }), 'evidence_incomplete', 'guide_workflow'],
    [evidence({ projectState: 'no_open_findings', primaryState: null }), 'answerable', 'answer_from_evidence'],
  ] as const)('%j → %s via %s', (ev, situation, pathway) => {
    expect(at(ev)).toMatchObject({ situation, pathway, action: 'invoke', capabilityId: 'operator_guidance', improvement: null });
  });

  it('offers a report beside the guidance when the evidence points at the system', () => {
    const s = at(evidence({ primaryState: 'likely_system_issue' }), { actor: admin });
    expect(s).toMatchObject({ situation: 'suspected_system_defect', pathway: 'human_judgment', capabilityId: 'operator_guidance' });
    expect(s.improvement).toMatchObject({ kind: 'suspected_system_defect', availability: 'available' });
    const asMember = at(evidence({ primaryState: 'likely_system_issue' }));
    expect(asMember.improvement).toEqual(s.improvement);
  });

  it('names a workflow limitation when the investigator for the named document is off', () => {
    const s = at(evidence({ primaryState: 'source_present_unread' }), { context: { documentId: 'doc-1' }, env: EVERYTHING });
    expect(s).toMatchObject({ situation: 'existing_workflow_limitation', pathway: 'inspect_evidence', capabilityId: 'operator_guidance' });
    expect(s.considered).toContainEqual({ pathway: 'investigate', capabilityId: 'extraction_investigator', availability: 'blocked', reason: 'disabled' });
  });

  it('reads the stage-2 facts from the guidance assessment without anything else', () => {
    expect(selectionEvidenceFromAssessment({
      intent: 'whats_missing', projectState: 'findings_open', others: [], openFindingCount: 1, sourceGapCount: 1,
      primary: { state: 'source_missing', nextSteps: ['upload_or_request_document'] } as never,
    })).toEqual({ projectState: 'findings_open', primaryState: 'source_missing', nextSteps: ['upload_or_request_document'] });
  });
});

describe('a requested or model-suggested capability cannot bypass the registry', () => {
  const req = (requestedCapabilityId: string, actor: CoordinationActor = admin, env: Record<string, string> = EVERYTHING) =>
    selectResolutionPathway({ statement: 'Investigate this', actor, env, context: { requestedCapabilityId } });

  it('keeps disabled capabilities disabled', () => {
    expect(req('general_investigation')).toMatchObject({ action: 'blocked', situation: 'capability_disabled', blockedReason: 'disabled' });
    expect(req('case_investigation')).toMatchObject({ action: 'blocked', blockedReason: 'disabled' });
  });

  it('refuses unknown ids and platform tools, even to the platform owner', () => {
    expect(req('do_anything')).toMatchObject({ action: 'blocked', situation: 'unsupported_request', blockedReason: 'unknown_capability', capabilityId: null });
    expect(req('repository_plan_generation', platformOwnerMember)).toMatchObject({ action: 'blocked', blockedReason: 'platform_only' });
    expect(req('linear_projection', admin)).toMatchObject({ action: 'blocked', blockedReason: 'platform_only' });
  });

  it('routes a member to the improvement report like any other member', () => {
    expect(req('improvement_request', member)).toEqual(req('improvement_request', admin));
    expect(req('improvement_request', member)).not.toMatchObject({ situation: 'missing_permission' });
  });

  it('routes a requested capability whose required inputs are present', () => {
    expect(req('resolution_case_workflow', member, OFF)).toMatchObject({ action: 'invoke', capabilityId: 'resolution_case_workflow' });
  });

  it('routes an available request', () => {
    expect(req('project_ask', member, ASK_ON)).toMatchObject({ action: 'invoke', capabilityId: 'project_ask' });
    expect(req('project_ask', member, OFF)).toMatchObject({ action: 'blocked', situation: 'capability_disabled' });
  });
});

describe('selection is deterministic and side-effect free', () => {
  it('returns the same frozen selection for the same input and records the registry', () => {
    const input = { statement: 'Why is this flagged?', actor: admin, env: OFF, evidence: evidence({ primaryState: 'likely_system_issue' }) };
    const a = selectResolutionPathway(input);
    expect(selectResolutionPathway(input)).toEqual(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(a.registryDigest).toBe(operatorCapabilityRegistryDigest());
    expect(RESOLUTION_SITUATIONS).toContain(a.situation);
  });

  it('reads no database, provider or network', () => {
    const source = readFileSync(join(__dirname, 'operatorResolutionSelector.ts'), 'utf8');
    expect(source).not.toMatch(/supabase|fetch\(|anthropic|@\/lib\/server\/ai\//i);
  });
});
