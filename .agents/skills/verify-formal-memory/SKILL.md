---
name: verify-formal-memory
description: Run TLA+ model checks for raiden's per-session memory and compaction invariants (formal/Memory.tla) after changes to src/session/memory/**, MEMORY jobs/forks in src/session/object.ts, or formal/Memory*.
---

Run `pnpm formal`.

## Triage

- Exit 12 (TLC invariant violation): invariant broken — inspect the printed action trace.
- Exit 20 (conformance failure): `src/session/memory/` took a transition forbidden by `formal/Memory.tla`.
- `types` diff failure: regenerate `src/session/memory/memory.types.ts` from `formal/`.
