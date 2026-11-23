# raiden verification index

## Baseline

- Launch: `pnpm verify` starts `pnpm dev` on a free port with dev admission from `.dev.vars`;
  `pnpm verify --stage dev` drives the deployed `raiden-dev` through Access with the owner's
  `cloudflared access login` token.
- Isolation: one free port and one session name per run. Concurrent local runs are safe when
  `.dev.vars` exists; without it, the first run to finish deletes the scaffold another run made.
- Doctor: `GET /api/health` answers 200 with version metadata.
- Driving: plain `fetch`, Node's `WebSocket`, the shared client in `src/protocol/client.ts`, and
  headless Chromium through `playwright-core` (the browser Playwright caches, no download).
- Evidence: `work/verify/<stamp>-<pid>/`, one JSON file per step, kept after cleanup.
- Cleanup: the spawned dev server's process group by PID, then a scaffolded `.dev.vars`; the
  run's PR is closed and its `raiden/<id>` branch deleted by id.
- GitHub: `gh` must be logged in; its token goes to the local vault in memory only, and the
  only repo written is `<login>/raiden-fixture`.

## Recipes

| Recipe                                              | Covers                                                                                            | Steps                                                                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [health](health.md)                                 | the Worker answers with its name and deployed version; the UI shell loads                         | 01, 02                                                                                                                         |
| [session-ping](session-ping.md)                     | a named Session object answers over HTTP, keeps state, opens a live socket                        | 03, 04, 05                                                                                                                     |
| [chat-survives-restart](chat-survives-restart.md)   | one real chat streams, reloads, applies a key once, and outlives a mid-turn SIGKILL               | 08, 09, `chat-draws-diagram`, 10, 25 (local only)                                                                              |
| [sidebar-two-sessions](sidebar-two-sessions.md)     | two sessions in the fixture's fold, live rows and titles, two contexts, phone, no rollback        | 11 to 17                                                                                                                       |
| [edit-to-pr](edit-to-pr.md)                         | vault, clone, the changes panel, Ship to a PR, push scope (I5), token absence (I4), clone-failed  | 07, 18 to 24                                                                                                                   |
| [chat-survives-redeploy](chat-survives-redeploy.md) | a turn on `raiden-dev` finishes across a real redeploy, resumed by the alarm alone                | `redeploy-mid-turn` (stage only)                                                                                               |
| [media](media.md)                                   | a screenshot tile, a pasted image the model reads, a recorded clip that plays inline              | `screenshot-inline`, `pasted-image-described`, `clip-plays-inline`                                                             |
| [model-login](model-login.md)                       | Settings logins: ChatGPT device flow, keys refused, the model chip, no secret in frames or bundle | `models-status` to `secrets-absent`, `turn-*`                                                                                  |
| [run-in-container](run-in-container.md)             | shell everywhere; container tests, restart and dev-server preview on a stage                      | `shell-runs`, `no-container-here`, `container-*`, `serve-preview`, `preview-isolated`, `preview-cross-session`, `sandbox-stop` |
| [access](access.md)                                 | who may reach raiden: dev admission, anonymous and cross-site refusal                             | 01, 06, and `access-refuses-anonymous` on a stage                                                                              |
| [setup](setup.md)                                   | the repo picker lists and starts; the CLI deploys, checks and removes a self-hosted raiden        | `picker-lists-repos`, `picker-starts-session`                                                                                  |
| [skills](skills.md)                                 | skills sync listed in Settings, global instructions obeyed, the skill tool materializing files    | `skills-synced`, `instructions-obeyed`, `skill-loaded`                                                                         |

## Not covered

- The JWT path with a real Access token is driven only by `--stage dev`. Forged, missing and
  malformed tokens, and the dev-guard refusal, are covered by the contract tests in
  `src/worker.test.ts`, not here.
- A push to `main` or another repo is refused by the proxy contract test (step 22), not by a
  push from the dev server: no route pushes anything but the session's own branch.
- Terminal commands and containers: the Workspace tools are file tools only.
- `removed` list frames: nothing deletes a session yet.
- `restart-mid-turn` on a stage and `redeploy-mid-turn` locally: each mode reports the other's
  step unrun.
