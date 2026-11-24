# Handoff: raiden coordinator, 2026-11-23

Read this, then `docs/program.md` (the unit table and every merge), `docs/decisions.md`, `AGENTS.md`, and `.agents/skills/verify-raiden/features/README.md`. Check live state (`git log`, `git worktree list`) before acting on anything here.

## Objective

raiden is the owner's personal Codex-like coding agent on Cloudflare, built on pi:

- Each chat is a Session Durable Object with a pi-durable `PiHarness` and a `@cloudflare/computer` Workspace.
- Home DO holds the session list, the vault (GitHub token, model logins), settings, skills and instructions.
- The sidebar lists chats per repo. It covers model login, a container sandbox with exec, previews and screenshots.

Wave 3 goal (owner): anyone can self-host it on their own Cloudflare account against any GitHub repo, set up end to end, then reach Codex-desktop-level ease.

## Working rules

- The coordinator runs one unit per thread, each in its own worktree branched from `main`, then reviews the evidence and merges.
- Merge recipe:
  1. Run `/Users/yesh/.claude/skills/yesh-router/scripts/gate-delegated-diff.sh $(git merge-base HEAD main) <paths>`.
  2. `git merge --no-ff`.
  3. `pnpm install --frozen-lockfile`, then `pnpm -s check`.
  4. `pnpm verify` when the merged tree differs from what the unit verified.
  5. Update `docs/program.md`: edit it, run `pnpm -s fmt`, then `perl -0pi -e 's/\|\n\n\| /|\n| /g' docs/program.md`, then commit.
  6. Settle the thread, remove the worktree, delete the branch.
- The repo has no git remote. Main is local only.
- Toolchain:
  - pnpm, oxlint/oxfmt with strict custom rules: no comments except TSDoc on exports, readable spacing, Effect `Match` over chained ternaries, no explicit return types, no unsafe `any`.
  - Effect 4.1.5. A new worktree needs `git submodule update --init vendor/effect`, then check out tag `effect@4.1.5` inside `vendor/effect`.
- Proof: `pnpm -s check` 3 times green, then `pnpm verify` (local, real Workers AI model), then `pnpm verify --stage dev` for deployed changes.
- `object.test.ts` "ends the turn when the message can't be read" has timed out once in about 5 runs. It's a known flake.

## Security limits (owner-set, still binding)

- Cloudflare token only inline: `CLOUDFLARE_API_TOKEN=$(security find-generic-password -s scotty-cloudflare -w) <cmd>`. Never print, log or commit tokens. Never source or cat env files.
- Touch only `raiden-dev*` Cloudflare resources, plus `raiden-try*` for proofs, created then destroyed. Never touch scotty's resources (scotty is a read-only reference). Never deploy to production.
- **Tell the owner before deploying raiden-dev.** They use it.
- GitHub token only inline via `$(gh auth token)`. Write only to `Yeshwanthyk/raiden-fixture`. Reading other repos is allowed.
- Never commit the owner's email, account IDs, or real `~/.pi` sessions. Don't change the Mac's power settings.

## Done in the last session (all on `main`, head `3985b62` plus this file)

| Work                                                                                                                                                                                                                                                                                                                                                              | Merge     | Proof                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Chunk 4 fixes: each (session, port) preview gets its own origin; an HMAC link is checked in the Worker before any Session wakes; single-use links; bounded pushes                                                                                                                                                                                                 | `9bbf329` | stage verify on the fixes, review "merge after fixes", all applied                                                                             |
| L. Launch: `raiden init/login/doctor/destroy`, `install.sh`, README quickstart, repo picker; `--zone` for app and preview hosts                                                                                                                                                                                                                                   | `7148029` | live proof created and destroyed `raiden-try`; `work/verify/20261122T-launch-zone-proof`                                                       |
| M. Chat Markdown (react-markdown + remark-gfm, no raw HTML) and ```mermaid diagrams drawn by `pele` (`src/ui/markdown.tsx`)                                                                                                                                                                                                                                       | `2c01c71` | verify all green incl. `chat-draws-diagram`; `work/verify/20261122T-chat-diagram/chat-diagram.png`                                             |
| S. Skills sync + global instructions: Settings → Skills syncs a GitHub repo/branch/folder (default `Yeshwanthyk/agent-skills`, `skills/`) through Home into R2; `raiden skills sync`; each chat lists skills and loads one with the `skill` tool into `/workspace/.raiden/skills/<name>/`; Settings → Instructions is a global AGENTS.md placed before the repo's | `5b605bf` | check 297 tests; verify 47/47 incl. `skills-synced`, `instructions-obeyed`, `skill-loaded`; `work/verify/20261123T-skills/settings-skills.png` |

Side changes in S:

- Contract tests run with `fsModuleCache: false`. workerd closed the Vitest socket with 1009 once the module reply grew too large. Tests are slower now.
- A preview-token test flake is fixed.

## Outstanding, in order

1. **raiden-dev runs an old build.** It predates the chunk 4 fixes, launch, Markdown/mermaid and skills. Next action: ask the owner, and on their "deploy", redeploy raiden-dev from main and run `pnpm verify --stage dev`. After that, a Sync in Settings is needed before skills work there.
2. The owner's model sign-ins on raiden-dev (ChatGPT, OpenCode Go, Anthropic). After them, the `turn-*` verify steps can run.
3. E. Dogfood raiden-dev end to end. The output is a ranked list of gaps.
4. Chunk 7 (pull a session down to local pi) and building D's ease-of-use design (`docs/ui/`). Each needs a separate go.

Known limits:

- Previews share a registrable domain with the app, so cookie tossing is possible. It's documented, and a separate zone is recommended.
- The first `cloudflared access login` times out and needs a retry.
- The README's `curl` install line needs a remote, which doesn't exist yet.
- Every model request now makes one extra call to Home.
