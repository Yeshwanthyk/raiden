# raiden

A personal coding-agent app on Cloudflare: one Session Durable Object per chat, holding a pi-durable harness and the repo in a `@cloudflare/computer` Workspace in the same SQLite. The plan is `docs/plan.md`; settled decisions are `docs/decisions.md`, and they win over code that disagrees.

## Sources of truth

- Effect `4.1.5`. Its source is in `vendor/effect` (run `git submodule update --init` if it is empty).
  - Check an API against that source and its tests before using it. Don't rely on Effect v3 docs or remembered APIs.
  - Platform and Schema APIs come from `effect` and `effect/*`. Don't add `@effect/platform` or `@effect/schema`.
  - `pnpm lint` runs `pnpm vendor:check`, which fails when `vendor/effect` is not the source of the installed version. To move: set the version in `package.json` for `effect` and every `@effect/*`, `pnpm install`, `git -C vendor/effect fetch --depth 1 origin tag effect@<v> && git -C vendor/effect checkout effect@<v>`, `git add vendor/effect`, then update the version above.
- Shapes are copied from scotty (`~/code/personal/scotty`) and ky (`~/code/personal/ky`). Before writing a new file or type, find the file:line it copies and name it in the PR. Don't invent a pattern either repo already has.

## Code

- Use Effect where typed errors, services, scopes or Schema help: the Worker, the Durable Objects, the CLI. Write pure code as plain functions.
- Decode untrusted input with Schema where it enters: HTTP, WebSocket messages, R2 objects, OAuth responses, CLI arguments, imported session files.
- `Effect.run*` only in host-boundary files listed in `oxlint.config.ts`. No `JSON.parse`, no type assertions except `as const`, no `throw` inside a generator, no `any`, no non-null assertions. State folds (`src/**/fold.ts`) are pure.
- No prose comments; rationale goes in the PR or `docs/`. No annotated return types; pin a contract with a typed variable or `satisfies`.
- Fix the code, never widen an override list or add a disable comment.
- Don't put plan chunk numbers in code, titles or messages.

## Lint stack

`oxlint.config.ts` layers, in order:

1. `@cloudflare/oxlint-config` (nkzw base plus type-aware safety rules), run with tsrs; `typeCheck` is on, so lint also reports compiler errors.
2. `@interfere/landmines`: no test doubles, no fixed sleeps or flake masking, no comments, no explicit return types.
3. `tools/oxlint/anti-slop/`: vendored from dmmulroy/anti-slop at the commit in `UPSTREAM`, including the Effect group. Ours to edit; record the upstream commit when merging updates.
4. `tools/oxlint/raiden/`: raiden's own rules, ported from scotty. Each rule has fixtures in `index.test.ts` that it must fail.

## Layout

- `vendor/` is read-only. `work/` is scratch, never committed; spikes go in `work/spikes/`, and their result goes into `docs/decisions.md` before the spike is deleted.

## Deployments

- `raiden-dev` is the owner's working deployment, holding their real sessions. Evals, experiments and throwaway sessions run on `raiden-eval` (`raiden-eval.yeshyendamuri.dev`), with `RAIDEN_CONFIG=work/eval/config.json` so the owner's `~/.config/raiden/config.json` keeps pointing at dev. `eval/main.ts` refuses any other host.
- A checkout without `work/eval/config.json` makes it with `RAIDEN_CONFIG=work/eval/config.json pnpm raiden init --name raiden-eval --zone yeshyendamuri.dev --account 9953c9d9989f69068510072b215beab9`, which needs a `CLOUDFLARE_API_TOKEN` with Containers Write.

## Checks

```sh
pnpm check   # fmt:check, lint (+ type check + vendor check), typecheck, test
```
