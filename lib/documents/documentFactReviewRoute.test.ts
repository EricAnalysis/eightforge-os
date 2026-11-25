import assert from 'node:assert/strict';
import { afterEach, describe, expect, it, vi } from 'vitest';

const {
  getActorContextMock,
  getSupabaseAdminMock,
  logActivityEventMock,
  triggerProjectValidationMock,
} = vi.hoisted(() => ({
  getActorContextMock: vi.fn(),
  getSupabaseAdminMock: vi.fn(),
  logActivityEventMock: vi.fn().mockResolvedValue({ ok: true }),
  triggerProjectValidationMock: vi.fn().mockResolvedValue({ status: 'triggered' }),
}));

vi.mock('@/lib/server/getActorContext', () => ({
  getActorContext: getActorContextMock,
}));

vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: getSupabaseAdminMock,
}));

vi.mock('@/lib/server/activity/logActivityEvent', () => ({
  logActivityEvent: logActivityEventMock,
}));

vi.mock('@/lib/validator/triggerProjectValidation', () => ({
  triggerProjectValidation: triggerProjectValidationMock,
}));

import { POST } from '@/app/api/documents/[id]/facts/review/route';

afterEach(() => {
  getActorContextMock.mockReset();
  getSupabaseAdminMock.mockReset();
  logActivityEventMock.mockClear();
  triggerProjectValidationMock.mockClear();
});

describe('document fact review route', () => {
  // V1 final closure (Audit D): the review and its journal entry are one
  // database transaction (record_document_fact_review). The audit payload the
  // route used to log separately travels in that call; nothing is written
  // outside it.
  it('audits previous and new review state with evidence metadata', async () => {
    const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const admin = {
      async rpc(name: string, args: Record<string, unknown>) {
        rpcCalls.push({ name, args });
        return {
          data: [{ review_id: args.p_review_id, replayed: false, reviewed_source_sha256: 'a'.repeat(64),
            reviewed_at: '2026-05-01T01:00:00.000Z' }],
          error: null,
        };
      },
      from(table: string) {
        if (table === 'documents') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({
                      data: {
                        id: 'doc-1',
                        organization_id: 'org-1',
                        project_id: 'project-1',
                        title: 'Invoice 001',
                        name: 'invoice-001.pdf',
                      },
                      error: null,
                    }),
                  };
                },
              };
            },
          };
        }
        if (table === 'document_fact_reviews') {
          return {
            select() {
              const query = {
                eq() {
                  return query;
                },
                order() {
                  return query;
                },
                limit: async () => ({
                  data: [
                    {
                      id: 'review-1',
                      field_key: 'vendor_name',
                      review_status: 'needs_followup',
                      reviewed_value_json: 'Stale Vendor Inc.',
                      notes: 'Machine value looked wrong',
                      reviewed_at: '2026-05-01T00:00:00.000Z',
                    },
                  ],
                  error: null,
                }),
              };
              return query;
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };

    getActorContextMock.mockResolvedValue({
      ok: true,
      actor: {
        actorId: 'user-1',
        organizationId: 'org-1',
        displayName: 'Operator',
        role: 'admin',
      },
    });
    getSupabaseAdminMock.mockReturnValue(admin);

    const response = await POST(
      new Request('http://localhost/api/documents/doc-1/facts/review', {
        method: 'POST',
        body: JSON.stringify({
          fieldKey: 'vendor_name',
          reviewStatus: 'confirmed',
          reviewedValueJson: 'Correct Vendor LLC',
          notes: 'Confirmed from invoice header',
          reviewedSourceSha256: 'a'.repeat(64),
        }),
        headers: { 'content-type': 'application/json' },
      }) as Parameters<typeof POST>[0],
      { params: Promise.resolve({ id: 'doc-1' }) },
    );

    assert.equal(response.status, 200);
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0]!.name, 'record_document_fact_review');
    // The journal row's organization, project and entity are derived inside the
    // transaction from the locked document (project-1 here).
    expect(rpcCalls[0]!.args).toEqual(expect.objectContaining({
      p_organization_id: 'org-1',
      p_document_id: 'doc-1',
      p_actor_id: 'user-1',
      p_field_key: 'vendor_name',
      p_review_status: 'confirmed',
      p_reviewed_value_json: 'Correct Vendor LLC',
      p_notes: 'Confirmed from invoice header',
      p_expected_latest_review_id: 'review-1',
      p_reviewed_source_sha256: 'a'.repeat(64),
      p_event_type: 'review_recorded',
      p_old_value: expect.objectContaining({
        field_key: 'vendor_name',
        previous_status: 'needs_followup',
      }),
      p_new_value: expect.objectContaining({
        field_key: 'vendor_name',
        new_status: 'confirmed',
        effective_value: 'Correct Vendor LLC',
        evidence: {
          document_id: 'doc-1',
          field_key: 'vendor_name',
          source_label: 'fact_ledger_review',
        },
      }),
    }));
    expect(logActivityEventMock).not.toHaveBeenCalled();
    const body = await response.json() as { review?: { reviewed_source_sha256?: string } };
    expect(JSON.stringify(body)).toContain('a'.repeat(64));
    expect(triggerProjectValidationMock).toHaveBeenCalledWith(
      'project-1',
      'review_confirmed',
      'user-1',
    );
  });
});
