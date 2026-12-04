import { z } from 'zod';

import {
  PHASE17_EVALUATION_VERSION,
  PHASE17_SCORING_VERSION,
  Phase17EvaluationRunSchema,
  Phase17FreezeSchema,
  Phase17PinsSchema,
} from '@/lib/evaluation/forgewing/phase17/phase17Contract';

export const PHASE17_SONNET_55_PRODUCTION_V13_MODEL = 'claude-sonnet-5-5' as const;
export const PHASE17_SONNET_55_PRODUCTION_V13_FRAMEWORK_VERSION =
  'phase17-continuation-qualification-contract-v13-sonnet-5-5-production-8000ms' as const;
export const PHASE17_SONNET_55_PRODUCTION_V13_EVALUATION_VERSION =
  'phase17-continuation-eval-v13-sonnet-5-5-production-8000ms' as const;
export const PHASE17_SONNET_55_PRODUCTION_V13_FREEZE_VERSION =
  'phase17-continuation-freeze-v13-sonnet-5-5-production-8000ms' as const;
export const PHASE17_SONNET_55_PRODUCTION_V13_REPORT_VERSION =
  'phase17-continuation-summary-v13-sonnet-5-5-production-8000ms' as const;
export const PHASE17_SONNET_55_PRODUCTION_V13_RUN_ID = /^phase17-sonnet-5-5-production-v13-[a-f0-9]{24}$/;

/** Exact sampling provenance: the request body has no temperature key. */
export const Phase17Sonnet55ProductionV13SamplingSchema = z.object({
  temperature: z.object({ state: z.literal('omitted') }).strict(),
}).strict();

const Phase17Sonnet55ProductionV13RequestContractSchema = Phase17PinsSchema.shape.requestContract
  .omit({ temperature: true })
  .extend({ sampling: Phase17Sonnet55ProductionV13SamplingSchema,
    thinking: z.object({ type: z.literal('adaptive'), effort: z.literal('low') }).strict(),
    schemaTransformation: z.literal('none-production-recovery-candidate-v2-schema'),
    bindsEffort: z.boolean(),
  })
  .strict();

export const Phase17Sonnet55ProductionV13PinsSchema = Phase17PinsSchema
  .omit({ temperature: true, requestContract: true })
  .extend({
    model: z.literal(PHASE17_SONNET_55_PRODUCTION_V13_MODEL),
    qualificationFrameworkVersion: z.literal(PHASE17_SONNET_55_PRODUCTION_V13_FRAMEWORK_VERSION),
    sampling: Phase17Sonnet55ProductionV13SamplingSchema,
    requestContract: Phase17Sonnet55ProductionV13RequestContractSchema,
    clientSourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    runnerSourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    /** Digest of the unchanged v1 evaluation/scoring/threshold implementation. */
    qualificationSemanticsSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type Phase17Sonnet55ProductionV13Pins = z.infer<typeof Phase17Sonnet55ProductionV13PinsSchema>;

export const Phase17Sonnet55ProductionV13FreezeSchema = Phase17FreezeSchema
  .omit({ freezeVersion: true, evaluationVersion: true, runId: true, pins: true })
  .extend({
    freezeVersion: z.literal(PHASE17_SONNET_55_PRODUCTION_V13_FREEZE_VERSION),
    evaluationVersion: z.literal(PHASE17_SONNET_55_PRODUCTION_V13_EVALUATION_VERSION),
    scoringVersion: z.literal(PHASE17_SCORING_VERSION),
    runId: z.string().regex(PHASE17_SONNET_55_PRODUCTION_V13_RUN_ID),
    pins: Phase17Sonnet55ProductionV13PinsSchema,
  })
  .strict();
export type Phase17Sonnet55ProductionV13Freeze = z.infer<typeof Phase17Sonnet55ProductionV13FreezeSchema>;

export const Phase17Sonnet55ProductionV13EvaluationRunSchema = Phase17EvaluationRunSchema
  .omit({ reportVersion: true, runId: true, pins: true })
  .extend({
    reportVersion: z.literal(PHASE17_SONNET_55_PRODUCTION_V13_REPORT_VERSION),
    runId: z.string().regex(PHASE17_SONNET_55_PRODUCTION_V13_RUN_ID),
    pins: Phase17Sonnet55ProductionV13PinsSchema,
  })
  .strict();
export type Phase17Sonnet55ProductionV13EvaluationRun = z.infer<typeof Phase17Sonnet55ProductionV13EvaluationRunSchema>;

/** Static proof that v2 changes model/request identity, not evaluation semantics. */
export const PHASE17_SONNET_55_PRODUCTION_V13_REUSED_SEMANTICS = Object.freeze({
  evaluationDefinition: PHASE17_EVALUATION_VERSION,
  scoring: PHASE17_SCORING_VERSION,
});

