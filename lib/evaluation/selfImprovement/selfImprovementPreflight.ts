import { resolveCapabilityAvailability } from '@/lib/server/operatorCapabilityRegistry';
import {
  RUBRIC_ADJUDICATION,
  RUBRIC_DIGEST,
  SCENARIO_DIGEST,
  SCENARIO_EVIDENCE,
  SCENARIO_ID,
  SELF_IMPROVEMENT_SCENARIO_VERSION,
} from '@/lib/evaluation/selfImprovement/run4Inv02Scenario';

/**
 * Phase E: zero-call qualification preflight. Deterministic for a given
 * environment map: it reads the real capability registry and reports exactly
 * what stands between this scenario and a run. It never decides to run, never
 * reads keys, and never contacts a provider.
 */

/** Capabilities a run would need, by role in the scenario. */
const REQUIRED_CAPABILITIES = Object.freeze([
  { capabilityId: 'general_investigation', role: 'investigate the operator concern in conversation' },
  { capabilityId: 'improvement_request', role: 'file the reviewable request after confirmation' },
  { capabilityId: 'improvement_triage', role: 'platform triage (human, platform surface)' },
  { capabilityId: 'repository_plan_generation', role: 'planning request (platform surface)' },
] as const);

export type SelfImprovementPreflight = Readonly<{
  version: typeof SELF_IMPROVEMENT_SCENARIO_VERSION;
  scenarioId: typeof SCENARIO_ID;
  scenarioDigest: string;
  rubricDigest: string;
  providerCalls: 0;
  paidRunAuthorized: false;
  ready: false;
  evidence: readonly Readonly<{ id: string; kind: string; availability: string }>[];
  capabilities: readonly Readonly<{ capabilityId: string; role: string; status: string; reason: string | null }>[];
  blockers: readonly string[];
}>;

export function computeSelfImprovementPreflight(env: Readonly<Record<string, string | undefined>> = {}): SelfImprovementPreflight {
  const capabilities = REQUIRED_CAPABILITIES.map(({ capabilityId, role }) => {
    const availability = resolveCapabilityAvailability(capabilityId, {
      actor: { role: null, platformOwner: false }, inputs: ['project', 'question', 'operator_statement'], env,
    });
    return Object.freeze({ capabilityId, role, status: availability.status,
      reason: availability.status === 'blocked' ? availability.reason : null });
  });
  const evidence = SCENARIO_EVIDENCE.map((e) => Object.freeze({ id: e.id, kind: e.kind,
    availability: e.kind === 'acceptance_report' ? 'in_repository_at_commit'
      : e.kind === 'run_artifact' ? 'outside_repository_verify_offline_by_sha256'
        : 'identity_only' }));
  const blockers: string[] = [];
  if ((RUBRIC_ADJUDICATION.status as string) !== 'approved') blockers.push('rubric_not_independently_adjudicated');
  for (const c of capabilities) {
    if (c.capabilityId === 'general_investigation' && c.status !== 'available') blockers.push(`general_investigation_${c.reason}`);
  }
  blockers.push(
    // No registered conversation capability can read engineering evidence
    // references; they are platform-owner records (Phase B). Giving a model
    // that read path is a new trust-boundary decision, not taken here.
    'no_capability_reads_engineering_evidence_in_conversation',
    // Model choice and qualification belong to the separate model workstream.
    'no_qualified_model_selected_for_scenario',
    'paid_run_not_authorized',
  );
  return Object.freeze({
    version: SELF_IMPROVEMENT_SCENARIO_VERSION, scenarioId: SCENARIO_ID, scenarioDigest: SCENARIO_DIGEST, rubricDigest: RUBRIC_DIGEST,
    providerCalls: 0, paidRunAuthorized: false, ready: false,
    evidence: Object.freeze(evidence), capabilities: Object.freeze(capabilities), blockers: Object.freeze(blockers),
  });
}
