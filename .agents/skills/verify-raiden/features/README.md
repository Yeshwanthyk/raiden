# raiden verification index

## Baseline

- Launch: `pnpm verify` starts `pnpm dev` on a free port with dev admission from `.dev.vars`;
  `pnpm verify --stage dev` drives a deployed `raiden-dev` through Access with a service token.
- Isolation: one free port and one session name per run. Concurrent local runs are safe when
  `.dev.vars` exists; without it, the first run to finish deletes the scaffold another run made.
- Doctor: `GET /api/health` answers 200 with version metadata.
- Driving: plain `fetch` and Node's `WebSocket`, the same requests a browser sends.
- Evidence: `work/verify/<stamp>-<pid>/`, one JSON file per step, kept after cleanup.
- Cleanup: the spawned dev server's process group by PID, then a scaffolded `.dev.vars`.

## Recipes

| Recipe                          | Covers                                                                     | Steps                                             |
| ------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------- |
| [health](health.md)             | the Worker answers with its name and deployed version; the UI shell loads  | 01, 02                                            |
| [session-ping](session-ping.md) | a named Session object answers over HTTP and its WebSocket and keeps state | 03, 04, 05, 06                                    |
| [access](access.md)             | who may reach raiden: dev admission, anonymous and cross-site refusal      | 01, 07, and `access-refuses-anonymous` on a stage |

## Not covered

- The JWT path with a real Access token is driven only by `--stage dev`, which has not run.
  Forged, missing and malformed tokens, and the dev-guard refusal, are covered by the contract
  tests in `src/worker.test.ts`, not here.
- The UI beyond its shell (`src/ui/` is a placeholder).
- The Home object has no protocol yet.
