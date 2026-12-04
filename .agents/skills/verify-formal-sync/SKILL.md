---
name: verify-formal-sync
description: Run TLA+ model checks for raiden's I2 exec lock (formal/Sync.tla) and recovery (formal/Recovery.tla) after changes to src/session/fold.ts, src/session/exec.ts, src/session/object.ts, src/session/workspace.ts, or formal/.
---

Run `pnpm formal`.

## Triage

- Exit 12 (TLC invariant violation): product/spec defect — inspect the printed counterexample trace.
- Exit 20 (conformance failure): implementation took a transition the TLA+ spec forbids — fix the code or update the spec.
- `types` diff failure: regenerate `src/session/sync.types.ts` from `formal/`.

Note: `formal/` drives `fold.ts`, not the `src/session/object.ts` host glue (`exec.test.ts` covers host ordering).
