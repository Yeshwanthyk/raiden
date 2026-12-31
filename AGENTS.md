# raiden

- `pnpm check` runs formatting, lint (+ typecheck + vendor check), `tsc`, lint-rule tests, and unit/contract tests.
- `vendor/` is read-only (check `vendor/effect` for Effect 4 APIs). `work/` is scratch, never committed.
- `raiden-dev` holds real sessions; evals and experiments use `raiden-eval` (`RAIDEN_CONFIG=work/eval/config.json`).
- Before shipping, run `pnpm providers:refresh` and commit the updated package pins, lockfile, model choices, Claude binary digest and Claude image pin in `wrangler.jsonc`. GitHub only deploys: it runs no tests and ships the committed versions, so run `pnpm check` and `RAIDEN_OFFLINE=1 pnpm verify:smoke` before merging.
- `site/` is the landing page (raiden.yeshyendamuri.dev), its own Worker, `raiden-landing`. Merging a change to it ships only the page, through `.github/workflows/site.yml`.
