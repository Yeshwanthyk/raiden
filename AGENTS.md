# raiden

- `pnpm check` runs formatting, lint (+ typecheck + vendor check), `tsc`, lint-rule tests, and unit/contract tests.
- `vendor/` is read-only (check `vendor/effect` for Effect 4 APIs). `work/` is scratch, never committed.
- `raiden-dev` holds real sessions; evals and experiments use `raiden-eval` (`RAIDEN_CONFIG=work/eval/config.json`).
