import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ create: vi.fn(), reserve: vi.fn(), telemetry: vi.fn(), tool: vi.fn() }));
vi.mock('@/lib/server/ai/claudeClient', () => ({ getClaudeClient: () => ({ messages: { create: mock.create } }) }));
vi.mock('@/lib/server/forgewingGates', () => ({ reserveForgewingProviderCall: mock.reserve }));
vi.mock('@/lib/server/forgewingProviderTelemetry', () => ({ recordForgewingProviderCallObservation: mock.telemetry }));
vi.mock('@/lib/server/ai/forgewingGeneralTools', () => ({
  FORGEWING_READ_TOOLS: [{ name: 'list_projects', input_schema: { type: 'object', properties: {} } }],
  executeForgewingReadTool: mock.tool,
}));

import { runForgewingGeneralConversation } from '@/lib/server/ai/forgewingGeneralConversation';

const args = {
  admin: {} as never, organizationId: 'org-a', actorId: 'user-a', projectId: 'project-a',
  question: 'Compare projects', history: [], model: 'qualified-test-model', dailyCap: 5,
};

beforeEach(() => {
  vi.clearAllMocks();
  mock.reserve.mockResolvedValue({ status: 'reserved', reservationId: 'reservation-a' });
  mock.telemetry.mockResolvedValue(true);
});

describe('general investigation tool loop', () => {
  it('reserves each provider call and sends only server-read tool results', async () => {
    mock.create.mockResolvedValueOnce({ model: args.model, stop_reason: 'tool_use',
      usage: { input_tokens: 30, output_tokens: 10 },
      content: [{ type: 'tool_use', id: 'call-a', name: 'list_projects', input: {} }],
    }).mockResolvedValueOnce({ model: args.model, stop_reason: 'end_turn',
      usage: { input_tokens: 30, output_tokens: 10 },
      content: [{ type: 'text', text: 'The two accessible projects are A and B.' }],
    });
    mock.tool.mockResolvedValue({ status: 'ok', projects: [{ id: 'a' }, { id: 'b' }] });

    await expect(runForgewingGeneralConversation(args)).resolves.toEqual({
      answer: 'The two accessible projects are A and B.', model: args.model,
    });
    expect(mock.reserve).toHaveBeenCalledTimes(2);
    expect(mock.tool).toHaveBeenCalledWith({ admin: args.admin, organizationId: 'org-a' },
      'list_projects', {});
    const secondRequest = mock.create.mock.calls[1]![0];
    expect(JSON.parse(secondRequest.messages[2].content[0].content)).toEqual({
      status: 'ok', projects: [{ id: 'a' }, { id: 'b' }],
    });
    expect(JSON.stringify(secondRequest.messages)).not.toContain('organizationId');
  });

  it('does not execute an unknown model-named tool', async () => {
    mock.create.mockResolvedValueOnce({ model: args.model, stop_reason: 'tool_use',
      usage: {}, content: [{ type: 'tool_use', id: 'call-a', name: 'write_correction', input: {} }],
    }).mockResolvedValueOnce({ model: args.model, stop_reason: 'end_turn',
      usage: {}, content: [{ type: 'text', text: 'That action is unavailable.' }],
    });
    await runForgewingGeneralConversation(args);
    expect(mock.tool).not.toHaveBeenCalled();
    expect(JSON.stringify(mock.create.mock.calls[1]![0].messages)).toContain('unsupported_tool');
  });

  it('records and rejects a returned-model substitution before any tool execution', async () => {
    mock.create.mockResolvedValueOnce({ model: 'claude-opus-5-5', stop_reason: 'tool_use',
      usage: { input_tokens: 30, output_tokens: 10 },
      content: [{ type: 'tool_use', id: 'call-a', name: 'list_projects', input: {} }],
    });
    await expect(runForgewingGeneralConversation(args))
      .rejects.toMatchObject({ code: 'provider_model_mismatch' });
    expect(mock.tool).not.toHaveBeenCalled();
    expect(mock.create).toHaveBeenCalledTimes(1);
    expect(mock.telemetry).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ outcome: 'provider_failed', returnedModel: 'claude-opus-5-5' }));
  });
});
