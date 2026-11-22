# Chat survives restart

One chat with the real model, Workers AI `@cf/deepseek-ai/deepseek-v4.1-flash-1017` through
`PiHarness`, streams its answer, keeps its transcript, applies each message once, and finishes
a turn that the Worker died in the middle of.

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
- C4: when the dev server is killed with SIGKILL while text is streaming and started again on
  the same port and `.wrangler` state, the turn is still running when the live view reopens and
  then finishes with no submit or retry from any client. One user entry, a non-empty answer, no
  `runFailure`. A turn that settled before the kill fails the step.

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
5. `25 restart-mid-turn`, local only: create `<run>-restart` on the fixture repo with the prompt
   as its first message and watch the live view until
   streamed text is non-empty; SIGKILL the dev server's process group; wait for the port to
   close; start `pnpm dev` again on the same port; open a new read-only live socket. Expect
   its first view to be busy (the turn did not finish before the kill), then the turn to settle
   with one user entry and an answer.

Every session here is on the fixture repo (see [edit-to-pr](edit-to-pr.md)), so `07 vault-write`
must pass first.

## Proof

`08-chat-streams.json` holds the streamed sample and the final answer; `09-chat-reload.json`
holds both transcripts and names `chat.png`; `10-submit-idempotent.json` holds the three
receipts and the counts; `25-restart-mid-turn.json` holds the text streamed before the kill,
the kill, restart and finish times, whether the reopened view was still busy, and the answer.
`dev-restarted.log` is the second server's output.

Scratch breaks seen red: with `operationId` dropped from the submit in `src/session/object.ts`,
`submit-idempotent` failed with three accepted receipts, two user entries and two answers;
with the step waiting for the turn to settle before the kill, `restart-mid-turn` failed on
`busyWhenReopened: false`.

## Gotchas

- Workers AI is remote even under `pnpm dev` (`"remote": true` in `wrangler.jsonc`), so the run
  needs a `wrangler login` session and network. A refused AI call shows up as a
  `runFailure.detail` in the UI and a failed step, never as a stubbed answer.
- Opening the live socket after the restart wakes the Session; `Lifecycle` resumes the turn on
  startup. The step proves no client re-sent anything, not that the alarm fired before any
  request arrived.
- Up to about a second of streamed text from before the kill can be generated again (S2); the
  step checks the settled answer, not that the stream continued from the same character.
- `--stage dev` runs C1 to C3 and reports `restart-mid-turn` as unrun: a stage cannot be killed
  from here. [chat-survives-redeploy](chat-survives-redeploy.md) is the stage's version of C4.
