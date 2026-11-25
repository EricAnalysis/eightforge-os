/**
 * V1 final closure (Codex D-02A): one stable request id per operator intent.
 *
 * Authority writes (corrections, reviews, precedence and relationship
 * decisions) are idempotent by request id in the database. A resubmission of
 * the same intent (a retry after a lost response, a double click) must reuse
 * its id so the database replays the recorded outcome instead of applying the
 * decision twice. The id is released once the intent has a definitive
 * outcome, so a later, separate decision gets a new one.
 */
export type IntentRequestIds = {
  /** The id for this intent: reused until `settle` is called for it. */
  idFor(intent: unknown): string;
  /** The intent reached a definitive outcome; the next identical intent is a new decision. */
  settle(intent: unknown): void;
};

function intentKey(intent: unknown): string {
  return JSON.stringify(intent, (_key, value) => (
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : value
  ));
}

export function createIntentRequestIds(newId: () => string = () => crypto.randomUUID()): IntentRequestIds {
  const pending = new Map<string, string>();
  return {
    idFor(intent) {
      const key = intentKey(intent);
      const existing = pending.get(key);
      if (existing) return existing;
      const id = newId();
      pending.set(key, id);
      return id;
    },
    settle(intent) {
      pending.delete(intentKey(intent));
    },
  };
}
