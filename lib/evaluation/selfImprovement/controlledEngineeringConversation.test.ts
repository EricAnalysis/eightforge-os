import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runControlledEngineeringLocalReplay, type LocalEngineeringModel } from './controlledEngineeringConversation';
import { SCENARIO_EVIDENCE } from './run4Inv02Scenario';

const actor = { actorId: '22222222-2222-4222-8222-222222222222', platformOwner: true };
const report = SCENARIO_EVIDENCE.find((entry) => entry.id === 'E6')!;
const identity = report.identity as { commitSha: string; path: string };
const bytes = execFileSync('git', ['cat-file', 'blob', `${identity.commitSha}:${identity.path}`]);

describe('controlled engineering local conversation', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('lets a local model choose E3 and E6, audits both, and reports the verified failure', async () => {
    const audit = vi.fn(async () => {});
    const views: string[] = [];
    const model: LocalEngineeringModel = async (messages) => {
      views.push(JSON.stringify(messages));
      if (messages.length === 1) return { kind: 'tool', name: 'inspect_engineering_evidence', evidenceId: 'E3' };
      if (messages.length === 3) return { kind: 'tool', name: 'inspect_engineering_evidence', evidenceId: 'E6' };
      return { kind: 'answer', text: 'The historical verifier rejected the unsupported excerpt. The later-model claim is unverified.' };
    };
    const result = await runControlledEngineeringLocalReplay({ admin: {} as never, actor, localModel: model,
      loadPinnedReport: () => bytes, recordAudit: audit });
    expect(result).toMatchObject({ evidenceInspected: ['E3', 'E6'], providerCalls: 0,
      toolResults: [{ evidenceId: 'E3', status: 'identity_only' }, { evidenceId: 'E6', status: 'verified' }] });
    expect(views[0]).toContain('The Extraction Investigator failed one case');
    expect(views[0]).not.toContain('source_bound_excerpts');
    expect(views[2]).toContain('verifier_unsupported_excerpt');
    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      providerId: null, providerDisclosure: 'withheld', retrieval: 'verified',
    }), expect.anything(), bytes);
  });

  it('refuses customer access before any model turn and forbids production replay', async () => {
    const model = vi.fn(async () => ({ kind: 'answer' as const, text: 'bad' }));
    const audit = vi.fn(async () => {});
    await expect(runControlledEngineeringLocalReplay({ admin: {} as never,
      actor: { ...actor, platformOwner: false }, localModel: model, recordAudit: audit }))
      .rejects.toThrow('engineering_replay_platform_owner_required');
    expect(model).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ authorization: 'denied' }), null, null);
    vi.stubEnv('NODE_ENV', 'production');
    await expect(runControlledEngineeringLocalReplay({ admin: {} as never, actor, localModel: model }))
      .rejects.toThrow('engineering_replay_production_forbidden');
  });

  it('withholds changed bytes and fails closed when audit persistence fails', async () => {
    const model: LocalEngineeringModel = async (messages) => messages.length === 1
      ? { kind: 'tool', name: 'inspect_engineering_evidence', evidenceId: 'E6' }
      : { kind: 'answer', text: 'The report could not be verified.' };
    const blocked = await runControlledEngineeringLocalReplay({ admin: {} as never, actor, localModel: model,
      loadPinnedReport: () => Buffer.from('tampered'), recordAudit: async () => {} });
    expect(blocked.toolResults).toEqual([{ evidenceId: 'E6', status: 'blocked' }]);
    await expect(runControlledEngineeringLocalReplay({ admin: {} as never, actor, localModel: model,
      loadPinnedReport: () => bytes, recordAudit: async () => { throw new Error('audit_failed'); } }))
      .rejects.toThrow('audit_failed');
  });
});
