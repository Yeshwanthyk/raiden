# Session ping

A chat's Session object, reached by name, answers over HTTP, remembers how often it was pinged,
and opens its read-only live socket with a snapshot.

## Behaviors

- S1: `POST /api/sessions/<name>/ping` answers `{ type: "pong", session: <name>, pings: n }`,
  with `n` one higher on each call.
- S2: `GET /api/sessions/<name>/live` with a WebSocket upgrade answers 101 and sends a
  `snapshot` frame with `rev` 0 first. The socket is read-only; a frame from the client closes it
  with 1008.
- S3: the count is kept in the object's SQLite.
- S4: `GET /api/sessions/<name>/live` without an upgrade answers 426.

## User entry points

- HTTP: `POST .../ping`.
- WebSocket: `.../live`.

## Drive

1. Two `POST .../ping` on a fresh name: expect 200 twice, `session` equal to the name, `pings`
   1 then 2.
2. Open `ws://<host>/api/sessions/<name>/live`: expect a first frame that decodes to
   `{ _tag: "snapshot", rev: 0 }`.
3. `GET .../live` without an upgrade: expect 426.

## Proof

`03-ping-http.json`, `04-live-snapshot.json` and `05-live-needs-upgrade.json` hold each status
and decoded body.

## Gotchas

- Names allow `A-Z a-z 0-9 _ -`, 1 to 64 characters; anything else is a 404 from the Worker.
- Reusing a name across runs starts the count above 1; the script makes a fresh name per run.
