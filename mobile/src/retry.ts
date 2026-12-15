export class RetryKeys {
  readonly #held = new Map<string, { readonly fingerprint: string; readonly key: string }>();
  readonly #mint: (prefix: string) => string;

  constructor(mint: (prefix: string) => string) {
    this.#mint = mint;
  }

  keyFor(slot: string, fingerprint: string, prefix = slot) {
    const existing = this.#held.get(slot);

    if (existing !== undefined && existing.fingerprint === fingerprint) {
      return existing.key;
    }

    const key = this.#mint(prefix);

    this.#held.set(slot, { fingerprint, key });

    return key;
  }

  clear(slot: string) {
    this.#held.delete(slot);
  }
}

export class CreateAttempt {
  #held: { readonly fingerprint: string; readonly id: string; readonly key: string } | undefined;
  readonly #mint: (prefix: string) => string;

  constructor(mint: (prefix: string) => string) {
    this.#mint = mint;
  }

  attemptFor(fingerprint: string) {
    if (this.#held !== undefined && this.#held.fingerprint === fingerprint) {
      return { id: this.#held.id, key: this.#held.key };
    }

    const next = {
      fingerprint,
      id: this.#mint("m"),
      key: this.#mint("create"),
    };

    this.#held = next;

    return { id: next.id, key: next.key };
  }

  clear() {
    this.#held = undefined;
  }
}

const pendingDrafts = new Map<string, string>();
const draftListeners = new Set<(sessionId: string) => void>();

export const enqueueDraftAddition = (sessionId: string, addition: string) => {
  const existing = pendingDrafts.get(sessionId);

  const combined =
    existing === undefined || existing.trim() === ""
      ? addition
      : `${existing.trimEnd()}\n\n${addition}`;

  pendingDrafts.set(sessionId, combined);

  for (const listener of draftListeners) {
    listener(sessionId);
  }
};

export const consumeDraftAddition = (sessionId: string) => {
  const value = pendingDrafts.get(sessionId);

  if (value !== undefined) {
    pendingDrafts.delete(sessionId);
  }

  return value;
};

export const subscribeDraftAddition = (listener: (sessionId: string) => void) => {
  draftListeners.add(listener);

  return () => {
    draftListeners.delete(listener);
  };
};
