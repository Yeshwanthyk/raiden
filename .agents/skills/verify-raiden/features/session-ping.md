# Session ping

A chat's Session object, reached by name, answers over HTTP and over its WebSocket and remembers
how often it was pinged.

## Behaviors

- S1: `POST /api/sessions/<name>/ping` answers `{ type: "pong", session: <name>, pings: n }`,
  with `n` one higher on each call.
- S2: `GET /api/sessions/<name>/live` with a WebSocket upgrade answers 101; a `{"type":"ping"}`
  frame gets a pong frame; any other frame gets
  `{ type: "error", message: "raiden expects a ping frame." }`.
- S3: the count is kept in the object's SQLite, so an HTTP ping after a WebSocket ping sees it.
- S4: `GET /api/sessions/<name>/live` without an upgrade answers 426.

## User entry points

- HTTP: `POST .../ping`.
- WebSocket: `.../live`.

## Drive

1. Two `POST .../ping` on a fresh name: expect 200 twice, `session` equal to the name, `pings`
   1 then 2.
2. Open `ws://<host>/api/sessions/<name>/live`, send `{"type":"ping"}`: expect a pong for the
   same name with `pings` 3. Send `hello`: expect the error frame.
3. `POST .../ping` again: expect `pings` at least 4.
4. `GET .../live` without an upgrade: expect 426.

## Proof

`03-ping-http.json`, `04-ping-websocket.json`, `05-ping-persisted.json` and
`06-live-needs-upgrade.json` hold each status and decoded body.

## Gotchas

- Names allow `A-Z a-z 0-9 _ -`, 1 to 64 characters; anything else is a 404 from the Worker.
- Reusing a name across runs starts the count above 1; the script makes a fresh name per run.
