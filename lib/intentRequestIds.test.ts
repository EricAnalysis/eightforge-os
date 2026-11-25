import { describe, expect, it } from 'vitest';
import { createIntentRequestIds } from './intentRequestIds';

describe('intent request ids (Codex D-02A)', () => {
  it('reuses one id for a resubmitted intent, independent of key order', () => {
    let n = 0;
    const ids = createIntentRequestIds(() => `id-${++n}`);
    const first = ids.idFor({ action: 'move', documentId: 'd1', direction: 'up' });
    expect(ids.idFor({ direction: 'up', documentId: 'd1', action: 'move' })).toBe(first);
  });

  it('gives a different intent its own id', () => {
    let n = 0;
    const ids = createIntentRequestIds(() => `id-${++n}`);
    expect(ids.idFor({ action: 'move', direction: 'up' })).not.toBe(ids.idFor({ action: 'move', direction: 'down' }));
  });

  it('a settled intent is a new decision next time', () => {
    let n = 0;
    const ids = createIntentRequestIds(() => `id-${++n}`);
    const first = ids.idFor({ action: 'set_governing', documentId: 'd1' });
    ids.settle({ action: 'set_governing', documentId: 'd1' });
    expect(ids.idFor({ action: 'set_governing', documentId: 'd1' })).not.toBe(first);
  });
});
