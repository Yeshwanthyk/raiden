# Run in a container

The agent runs shell commands on the Workspace everywhere, and on a stage with containers it
also runs tests in a real Linux container, survives that container dying, and serves a dev
server the user sees in the Preview tab.

## Behaviors

- X1: locally the `shell` tool (worker-shell) runs `ls` on `/workspace` and its output lands in
  the transcript; no `container` tool is registered, and the sandbox and preview routes
  answer 404.
- X2: on `raiden-dev`, "Run the tests." runs `npm test` with the `container` tool and exits 0.
  While it runs, the pill reads "Running <command>" and the tool row streams output.
- X3: after the sandbox is stopped, the next container command starts a new container
  (`/proc/1` is newer than the stop) and `package.json` is still there: the Workspace pushed it.
- X4: "Start the dev server." starts Vite on 5173 with the `serve` tool. The preview answers
  200; after the agent edits `index.html`'s title with a file tool, the next preview shows the
  new title, because each preview pushes the Workspace first.

## User entry points

- HTTP: `POST /api/sessions/<id>/messages` (the prompts), `POST .../sandbox` with
  `{"action":"stop"}`, `GET .../preview/5173/`.
- WebSocket: `.../live` for the tool rows.
- Browser: `/s/<id>`, the Preview tab.

## Drive

`pnpm verify --only exec` runs only these steps (and access on a stage).

1. Local: `shell-runs` asks for `ls` through the shell tool; `no-container-here` posts a
   sandbox stop and fetches a preview.
2. Stage: `container-tests` creates `<run>-exec` on the fixture with "Run the tests.", waits for
   the `running_command` pill and a live `.tool-output` on the running container row, and
   screenshots it, then waits for the turn to settle.
3. `container-restart` stops the sandbox, then asks the container tool for
   `stat -c %Y /proc/1 && cat package.json`.
4. `serve-preview` asks for the dev server, fetches the preview, asks for the title edit,
   fetches again, then opens the Preview tab and screenshots it.

## Proof

`container-tests.json` (pill, live, runs with exit codes and output, answer),
`container-restart.json` (stop time, container start time, last run), `serve-preview.json`
(serve runs, titles before and after, `shown`: the fixture's heading rendered in the Preview frame), and `container-running.png`,
`container-tests.png`, `serve-preview.png`. Locally `shell-runs.json` and
`no-container-here.json`.

## Gotchas

- The first container command cold-starts the container and installs `node_modules`, which
  stays in the container (`ignore`), so a restart reinstalls.
- computerd's startup errors are not in `wrangler tail raiden-dev`; read Workers Observability
  for the container's application id (see `docs/setup.md` §Containers).
- The model picks the command. A run that pipes everything through `tail` streams nothing until
  the end and can fail `live`; rerun before blaming the stream.
