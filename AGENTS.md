# raiden

A personal coding-agent app on Cloudflare: one Session Durable Object per chat, holding a pi-durable harness with a native git clone in its container (Boxes hold a `@cloudflare/computer` Workspace). Settled non-derivable decisions live in `docs/decisions.md`.

## Conventions

- Check Effect APIs against `vendor/effect` source and tests before using them; do not rely on Effect v3 APIs.
- Use Effect where typed errors, services, scopes, or Schema help (Worker, Durable Objects, CLI); write pure logic as plain functions.
- Decode untrusted input with `Schema` at ingress (HTTP, WebSocket, R2, OAuth, CLI, imported files).
- Do not put plan chunk numbers in code, titles, or messages.
- `vendor/` is read-only. `work/` is scratch and never committed.

## Deployments

- `raiden-dev` holds the owner's real sessions. Evals and throwaway experiments run on `raiden-eval` (`raiden-eval.yeshyendamuri.dev`) with `RAIDEN_CONFIG=work/eval/config.json` (account `9953c9d989f69068510072b215beab9`).

## Checks

- `pnpm check` — formatting, lint (+ typecheck + vendor check), `tsc`, lint-rule tests, unit/contract tests.
- `pnpm formal` — TLA+ model checks (`Sync`, `Recovery`, `Memory`), generated types diff, conformance, and mutants.
- `pnpm verify --help` — end-to-end verification suites and flags.
