# Chat survives redeploy

A turn on the deployed `raiden-dev` Worker finishes across a real `wrangler deploy` in the middle
of it, resumed by the Session object's alarm on the new version, with no client call in between.

## Behaviors

- R1: a `wrangler deploy` of `raiden-dev` while the answer is streaming moves `/api/health` to a
  new `version.id`.
- R2: after the deploy, the Session object runs an alarm on the new version: `wrangler tail`
  shows an event with `scheduledTime`, no `cron`, and `scriptVersion.id` equal to the new id.
- R3: no live socket, submit or ping reaches that session between the deploy and the alarm. The
  first snapshot of the socket opened after the alarm is already settled: one user entry, a
  non-empty answer, no `runFailure`.

## User entry points

- HTTP: `POST /api/sessions/<name>/messages` through `src/protocol/client.ts`.
- WebSocket: `.../live`, read-only.
- The deploy: `wrangler deploy` of the `CLOUDFLARE_ENV=dev vite build` output.

## Drive

Stage only (`pnpm verify --stage dev`); locally the step prints `unrun`.

1. `CLOUDFLARE_ENV=dev vite build`. Refuse unless `dist/raiden/wrangler.json` names `raiden-dev`.
2. Read `version.id` A from `/api/health`.
3. Start `wrangler tail raiden-dev --format json`; poll `/api/health` until the tail shows one
   of those requests, so the tail is connected before the turn starts.
4. On `<run>-redeploy`, submit the prompt and watch the live view until streamed text is
   non-empty; close the socket.
5. `wrangler deploy`; poll `/api/health` until `version.id` B differs from A.
6. Wait for a tail alarm event on B. `/api/health` does not touch the Session object.
7. Only then open the live socket. Expect the first view to be settled, with one user entry and
   an answer.

## Proof

`11-redeploy-mid-turn.json` holds A and B, the text streamed before the deploy, the times the
socket closed, the new version answered and the alarm was seen, the alarm events, whether the
first view was busy, and the answer. `tail.log` is the raw tail, `build.log` and `deploy.log`
are wrangler's output.

## Gotchas

- The tail emits an event when an invocation ends, so the alarm event can trail the turn by the
  length of that alarm. A first view that is still busy fails the step; it does not wait.
- If the turn settles before the deploy lands, no alarm runs on B and the step times out after
  three minutes; the prompt asks for two hundred lines to leave room for the upload.
- The step redeploys whatever is checked out. Run it from the branch you mean to leave on
  `raiden-dev`.
