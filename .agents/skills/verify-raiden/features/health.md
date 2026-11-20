# Health

The owner can see that raiden is up and which version of it is running.

## Behaviors

- H1: `GET /api/health` answers 200 with `{ name: "raiden", version: { id, tag, timestamp } }`.
- H2: `GET /` serves the UI shell (`index.html` with `<div id="root">`).

## User entry points

- A browser or `curl` on `/api/health`.
- A browser on `/`.

## Drive

1. `GET /api/health`: expect 200 and a body that decodes to the shape in H1.
2. `GET /`: expect 200 and HTML containing `id="root"`.

## Proof

`01-doctor-health.json` holds the decoded body; `02-ui-shell.json` holds the status and whether
the root element was present.

## Gotchas

- Locally `version.id` is an id miniflare makes up and `tag` is empty; only a deployed Worker
  has a real version id (shape part 8, gap 10).
- `/` is served from assets through the Worker (`run_worker_first`), so a failing Access check
  turns it into the refusal, not the page.
