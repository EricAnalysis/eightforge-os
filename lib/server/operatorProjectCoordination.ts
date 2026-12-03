import { isContractCeilingQuestion } from '@/lib/contracts/contractCeilingPresentation';
import { guardedA2ServingEnabled } from '@/lib/server/guardedA2FactRead';
import {
  selectionEvidenceFromReportedState,
  selectResolutionPathway,
  type ResolutionSelection,
} from '@/lib/server/operatorResolutionSelector';

/**
 * Phase C: the one mapping from "an operator said this about a project" to the
 * ForgeWing selection, shared by every project entry point (the project Ask
 * bar via /coordinate, and the global command bar and Ask page via
 * /api/ask/project). A pure function call, never an HTTP hop, so no entry
 * point can route to another in a loop.
 *
 * Deterministic and read-only: it reuses the registry and selector, calls no
 * provider and activates nothing. The decision is advice to the client; the
 * entry point the operator then uses re-checks every gate itself.
 */
export function coordinateProjectStatement(params: Readonly<{
  statement: string;
  actor: Readonly<{ role: string | null; platformOwner: boolean }>;
  context?: Readonly<{
    focusFindingId?: string | null;
    documentId?: string | null;
    resolutionCaseId?: string | null;
    requestedCapabilityId?: string | null;
  }>;
  reportedEvidenceState?: unknown;
}>): ResolutionSelection {
  return selectResolutionPathway({
    statement: params.statement,
    contractCeilingQuestion: guardedA2ServingEnabled() && isContractCeilingQuestion(params.statement),
    context: {
      focusFindingId: params.context?.focusFindingId ?? null,
      documentId: params.context?.documentId ?? null,
      resolutionCaseId: params.context?.resolutionCaseId ?? null,
      requestedCapabilityId: params.context?.requestedCapabilityId ?? null,
    },
    evidence: selectionEvidenceFromReportedState(params.reportedEvidenceState),
    actor: { role: params.actor.role, platformOwner: params.actor.platformOwner === true },
  });
}

/** Capabilities a deterministic project Ask answer already satisfies: no handoff is needed. */
const ANSWERED_BY_PROJECT_ASK: ReadonlySet<string> = new Set(['project_ask', 'contract_ceiling_answer']);

export type ProjectAskHandoff = Readonly<{
  situation: string;
  action: ResolutionSelection['action'];
  capabilityId: string | null;
  nextAction: string;
}>;

/**
 * What a surface that can only show a deterministic project answer (the
 * command bar, the Ask page) should tell the operator when ForgeWing would
 * route the statement elsewhere: guidance, an investigation, an improvement
 * report, or a blocked/unavailable capability. Null when the plain answer is
 * the right pathway. Carries no statement text and no registry internals.
 */
export function projectAskHandoff(selection: ResolutionSelection): ProjectAskHandoff | null {
  if (selection.action === 'invoke' && selection.capabilityId && ANSWERED_BY_PROJECT_ASK.has(selection.capabilityId)) return null;
  return Object.freeze({
    situation: selection.situation,
    action: selection.action,
    capabilityId: selection.capabilityId,
    nextAction: selection.nextAction,
  });
}
