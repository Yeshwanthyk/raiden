# Chat streams and reloads

One chat with the real model, Workers AI `@cf/deepseek-ai/deepseek-v4.1-flash-1017` through
`PiHarness`, streams its answer, keeps its transcript, and applies each message once. It needs a container, so
it runs on a stage only. A turn the Worker died in the middle of is
[chat-survives-redeploy](chat-survives-redeploy.md).

## Behaviors

- C1: a message sent from the UI composer streams its answer into
  `.answer[data-streaming="true"]` (from `docs["pi.live"].generation`), and the streamed text
  becomes the start of the settled `.answer[data-role="assistant"]`.
- C2: reloading `/s/<name>` shows the same user message and the same answer, rebuilt from the
  live socket's snapshot.
- C3: `POST /api/sessions/<name>/messages` with the same `Idempotency-Key` answers
  `accepted: true` once and `accepted: false` on every retry, during and after the turn; the
  transcript holds one user entry and one answer.
- C5: a settled answer renders as Markdown, and a ```mermaid block in it is drawn by pele as an
  SVG inside `.diagram`, not shown as source. Raw HTML in a reply is never rendered (contract
  test `src/ui/markdown.test.tsx`).

## User entry points

- A browser on `/s/<name>`; `/` opens a new session.
- HTTP: `POST .../messages` with `Idempotency-Key` and `{ "text": ... }`, through
  `src/protocol/client.ts`.
- WebSocket: `.../live`, read-only, `snapshot` then `ops` frames with a per-socket `rev`.

## Drive

1. `08 chat-streams`: headless Chromium opens `/`, starts a session on the fixture repo with the
   prompt as its first message, and waits for the connection to read `open`. Expect the streaming answer to appear, then the
   `Working` row to go away, leaving an answer that starts with the streamed text.
2. `09 chat-reload`: reload the page. Expect one user message equal to the prompt and a last
   answer equal to the one before the reload. Writes `chat.png`.
3. `chat-draws-diagram` (after `ship-hidden-clean`): start a session asking for a one-line
   intro and a three-box ```mermaid flowchart. Expect one `.diagram svg` holding Idea, Build
   and Ship, and no `.diagram[data-failed]`. Writes `chat-diagram.png`.
4. `10 submit-idempotent`: create `<run>-once` on the fixture repo and wait for its first turn
   to settle (a submit before the clone answers 409). Then submit twice with one key, wait for
   the turn to settle on the live view, submit a third time. Expect `true, false, false`, one user entry,
   one answer.

Every session here is on the fixture repo (see [edit-to-pr](edit-to-pr.md)), so `07 vault-write`
must pass first.

## Proof

`08-chat-streams.json` holds the streamed sample and the final answer; `09-chat-reload.json`
holds both transcripts and names `chat.png`; `10-submit-idempotent.json` holds the three
receipts and the counts.

Scratch breaks seen red: with `operationId` dropped from the submit in `src/session/object.ts`,
`submit-idempotent` failed with three accepted receipts, two user entries and two answers.

## Gotchas

- Workers AI is remote even under `pnpm dev` (`"remote": true` in `wrangler.jsonc`), so the run
  needs a `wrangler login` session and network. A refused AI call shows up as a
  `runFailure.detail` in the UI and a failed step, never as a stubbed answer.

## Fenced viz on eval

With the candidate deployed on eval and a `cloudflared access login` for that origin, run:

```sh
RAIDEN_URL=https://raiden-eval.yeshyendamuri.dev pnpm verify:dev --only chat --no-redeploy --no-tail
```

`chat-viz-fences` asks for the Captain row preview and an invalid block in the same answer. It captures
`viz-desktop.png`, reloads at 375px, selects Done and Needs you inside the frame, and captures
`viz-phone.png`. The step checks that the inspector shows the selected row, the invalid source
remains readable, only one frame was mounted, and the page does not overflow. If the model
rewrites the requested blocks, inspect the transcript before attributing failure to the renderer.
