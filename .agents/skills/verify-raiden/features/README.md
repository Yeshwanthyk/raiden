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
- Cleanup: the spawned dev server's process group by PID, then a scaffolded `.dev.vars`.

## Recipes

| Recipe                                              | Covers                                                                                           | Steps                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| [health](health.md)                                 | the Worker answers with its name and deployed version; the UI shell loads                        | 01, 02                                            |
| [session-ping](session-ping.md)                     | a named Session object answers over HTTP, keeps state, opens a live socket                       | 03, 04, 05                                        |
| [chat-survives-restart](chat-survives-restart.md)   | one real chat streams, reloads, applies a key once, and outlives a mid-turn SIGKILL              | 07, 08, 09, 17 (local only)                       |
| [sidebar-two-sessions](sidebar-two-sessions.md)     | two sessions on two repos in the sidebar, live rows and titles, two contexts, phone, no rollback | 10, 11, 12, 13, 14, 15, 16                        |
| [chat-survives-redeploy](chat-survives-redeploy.md) | a turn on `raiden-dev` finishes across a real redeploy, resumed by the alarm alone               | `redeploy-mid-turn` (stage only)                  |
| [access](access.md)                                 | who may reach raiden: dev admission, anonymous and cross-site refusal                            | 01, 06, and `access-refuses-anonymous` on a stage |

## Not covered

- The JWT path with a real Access token is driven only by `--stage dev`. Forged, missing and
  malformed tokens, and the dev-guard refusal, are covered by the contract tests in
  `src/worker.test.ts`, not here.
- The UI beyond chat and the sidebar: no Workspace, panel or tools yet.
- `removed` list frames: nothing deletes a session yet.
- `restart-mid-turn` on a stage and `redeploy-mid-turn` locally: each mode reports the other's
  step unrun.
