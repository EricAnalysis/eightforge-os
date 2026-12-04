import { randomUUID } from 'node:crypto';
import type { EngineeringEvidenceAuditClient } from '@/lib/server/controlledEngineeringEvidenceAccess';
import { readControlledRun4Evidence, recordEngineeringEvidenceAccess } from '@/lib/server/controlledEngineeringEvidenceAccess';
import { RUNTIME_VISIBLE, SCENARIO_EVIDENCE } from './run4Inv02Scenario';
import { buildQualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';
import { resolveWorkflowPlatformReviewAccess, type WorkflowPlatformReviewer } from '@/lib/server/workflowPlatformReviewAccess';

/** This is a local deterministic replay contract. It has no provider client. */
export type LocalEngineeringModel = (messages: readonly Readonly<{ role: 'user' | 'assistant' | 'tool';
  content: string }>[]) => Promise<Readonly<{
    kind: 'tool'; name: 'inspect_engineering_evidence'; evidenceId: string;
  }> | Readonly<{ kind: 'answer'; text: string }>>;

export type EngineeringReplayTrace = Readonly<{
  requestId: string;
  answer: string;
  evidenceInspected: readonly string[];
  toolResults: readonly Readonly<{ evidenceId: string; status: string }> [];
  providerCalls: 0;
}>;

/**
 * Isolated Run 4 conversation replay. A model chooses an evidence id, never a
 * path/reference. The server binds it to the frozen scenario, audits each
 * decision, and returns only locally verified material to the local mock.
 * There is deliberately no remote provider adapter or customer route.
 */
export async function runControlledEngineeringLocalReplay(params: Readonly<{
  admin: EngineeringEvidenceAuditClient;
  actor: WorkflowPlatformReviewer & { actorId: string };
  localModel: LocalEngineeringModel;
  loadPinnedReport?: () => Uint8Array;
  recordAudit?: typeof recordEngineeringEvidenceAccess;
}>): Promise<EngineeringReplayTrace> {
  if (process.env.NODE_ENV === 'production') throw new Error('engineering_replay_production_forbidden');
  const requestId = randomUUID();
  if (!resolveWorkflowPlatformReviewAccess(params.actor).allowed) {
    await (params.recordAudit ?? recordEngineeringEvidenceAccess)(params.admin, {
      executionContext: 'controlled_engineering_qualification', requestId,
      actorId: params.actor.actorId, refDigestSha256: null, providerId: null,
      authorization: 'denied', retrieval: 'not_attempted', providerDisclosure: 'withheld',
    }, null, null);
    throw new Error('engineering_replay_platform_owner_required');
  }
  const messages: Array<{ role: 'user' | 'assistant' | 'tool'; content: string }> = [{
    role: 'user', content: JSON.stringify(RUNTIME_VISIBLE),
  }];
  const inspected: string[] = [];
  const toolResults: Array<{ evidenceId: string; status: string }> = [];
  for (let round = 0; round < 4; round += 1) {
    const turn = await params.localModel(messages);
    if (turn.kind === 'answer') {
      if (!turn.text.trim()) throw new Error('engineering_replay_empty_answer');
      return { requestId, answer: turn.text, evidenceInspected: inspected,
        toolResults, providerCalls: 0 };
    }
    if (turn.name !== 'inspect_engineering_evidence' || typeof turn.evidenceId !== 'string') {
      throw new Error('engineering_replay_tool_unsupported');
    }
    const evidence = SCENARIO_EVIDENCE.find((item) => item.id === turn.evidenceId);
    if (!evidence) {
      await (params.recordAudit ?? recordEngineeringEvidenceAccess)(params.admin, {
        executionContext: 'controlled_engineering_qualification', requestId,
        actorId: params.actor.actorId, refDigestSha256: null, providerId: null,
        authorization: 'denied', retrieval: 'not_attempted', providerDisclosure: 'withheld',
      }, null, null);
      messages.push({ role: 'tool', content: JSON.stringify({ status: 'unknown_evidence_id' }) });
      toolResults.push({ evidenceId: turn.evidenceId, status: 'unknown_evidence_id' });
      continue;
    }
    const ref = buildQualificationEvidenceRef({ reviewer: params.actor, kind: evidence.kind,
      identity: evidence.identity, attachedAt: '2026-12-04T00:00:00Z' });
    if (!ref.ok) throw new Error('engineering_replay_reference_invalid');
    let result: unknown;
    let status: string;
    if (evidence.id === 'E6') {
      const read = await readControlledRun4Evidence({ admin: params.admin, actor: params.actor,
        requestId, reference: ref.ref, providerId: null, approvedProviderId: null,
        loadPinnedReport: params.loadPinnedReport, recordAudit: params.recordAudit });
      status = read.status;
      result = read.status === 'verified'
        ? { status: read.status, evidenceId: evidence.id, reference: ref.ref.identity, report: read.inspection }
        : { status: read.status, evidenceId: evidence.id, reason: read.reason };
    } else {
      // Other identities have no authorized artifact reader in this replay.
      // An assertion identity can be examined, but it is not source bytes.
      await (params.recordAudit ?? recordEngineeringEvidenceAccess)(params.admin, {
        executionContext: 'controlled_engineering_qualification', requestId,
        actorId: params.actor.actorId, refDigestSha256: ref.ref.refDigestSha256, providerId: null,
        authorization: 'allowed', retrieval: 'not_attempted', providerDisclosure: 'withheld',
      }, ref.ref, null);
      status = 'identity_only';
      result = { status, evidenceId: evidence.id, reference: ref.ref.identity,
        limitation: 'artifact content unavailable in this controlled replay' };
    }
    inspected.push(evidence.id);
    toolResults.push({ evidenceId: evidence.id, status });
    messages.push({ role: 'assistant', content: JSON.stringify(turn) });
    messages.push({ role: 'tool', content: JSON.stringify(result) });
  }
  throw new Error('engineering_replay_round_limit');
}
