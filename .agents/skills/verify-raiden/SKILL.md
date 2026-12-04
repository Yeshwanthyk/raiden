---
name: verify-raiden
description: Run raiden end-to-end verification against local pnpm dev or deployed raiden-dev after changes to wrangler.jsonc, vite.config.ts, src/worker.ts, src/access/, src/github/, or Durable Objects.
---

Run `pnpm verify --help` for suites and flags (`pnpm verify:smoke` for fast smoke, `pnpm verify:dev` for deployed `raiden-dev`; refuses `prod`).

## Rules

- A pass requires state read back through a second request (not just the write response). `raiden doctor` alone proves nothing about Durable Objects.
- Concurrent runs share `.dev.vars` scaffolding; do not overlap local runs.
- After an abrupt `SIGKILL`, read `work/verify/<run>/owned.json` and stop leftover process groups with `kill -TERM -<pid>`.
