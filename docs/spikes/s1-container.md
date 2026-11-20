# Spike S1: the container backend on a real repo

Status: partly answered. No container ran. `CLOUDFLARE_API_TOKEN` was not set and Docker is not installed on this Mac, so the spike Worker was never deployed. Questions 3 and 4 are answered from source. Questions 1 and 2 still need a deploy.

Every claim carries one of three labels:

- **measured**: run during this spike.
- **from source**: read in `@cloudflare/computer@0.11.4`.
- **not yet measured**: still open.

Source paths are relative to `node_modules/@cloudflare/computer/`.

## Setup

- **Spike Worker:** `work/spikes/s1`. It is gitignored and has its own `package.json`. It pins `@cloudflare/computer` 0.11.4, `just-bash` 3.6.1, `@platformatic/vfs` and wrangler 4.166.0.
  - One `Session` Durable Object holds a `Workspace` with two backends: `WorkerShellBackend` (id `shell`) and `ContainerBackend` (id `container`, `instance: "standard-2"`, `egress: direct`, `ignore: ["**/node_modules"]`). It is built with `withWorkspaceContainer`.
  - The shape comes from ky `src/server.ts:169-182`, where the DO holds a `Workspace` with `createGitClient()`.
  - The Dockerfile is the upstream `examples/container` one at tag `@cloudflare/computer@0.11.4`: the computerd image, then debian-slim, fuse3 and Node 22.
- **Routes:** `/s/:name/{clone,exec,push,race,dev,preview/:port,kill,read}`. Together they cover every check in the "Finishing" section.
- **Fixture:** `uzakotim/vite-react-vitest-template` at `ea25b53`. It uses React 19, Vite 6 and Vitest 3.0.7, and has one test.
  - `"test": "vitest"` stays in watch mode, so run it as `CI=1 npm test`.
  - It has `yarn.lock` but no `package-lock.json`, so use `npm i`, not `npm ci`.

## Verdicts

### 1. Does the container backend work on a real repo? Not yet measured

Measured locally on the worker-shell backend, under `wrangler dev` with the container disabled:

- `git.clone` (depth 1) into the Workspace took 409 ms from one run and produced 40 entries from `fs.find`.
- `ls -la`, `head package.json` and an append to `README.md` all ran on the worker-shell backend with exit code 0 and took 3–41 ms each. The append can be read back through `fs.readFile`.
- With containers disabled, the container backend fails cleanly: `WorkspaceContainerAPI: DO is not container-enabled`.
- `tsc` on the spike passes.

Wiring that raiden will need. Each item was measured, as an error until it was fixed:

- **`__getWorkspaceStub()` on the DO.** A DO that builds `Workspace` directly, as ky does, instead of using `withWorkspace`, must define this method. Without it, worker-shell `exec` fails with "The RPC receiver does not implement the method `__getWorkspaceStub`". The mixin's version is at `dist/index.js:8924`, and `WorkspaceServiceProxy` calls it at `dist/index.js:9577`.
- **The `@platformatic/vfs` peer.** `@cloudflare/computer/git` needs it. ky already depends on it in `package.json:50`.
- **`lib: ["esnext"]`.** The tsconfig needs it. With `es2024`, `Symbol.dispose` is missing and the `LOADER` binding fails to type-check against `WorkerShellLoader`.

`npm i && CI=1 npm test` inside the container is not yet measured.

A native baseline on the Mac is included only as a reference for the fixture's size (Node 22.22.2, npm 10.9.7, one run each, measured):

| Step                    | Time                  |
| ----------------------- | --------------------- |
| `npm i`, cold npm cache | 10.8 s                |
| `npm i`, warm cache     | 1.0 s                 |
| `CI=1 npm test`         | 1.6 s (1 test passed) |

`node_modules` holds 7,277 files and 102 MB. Those numbers are why `ignore: ["**/node_modules"]` is set: ignored paths stay local to the container and never sync into the DO's SQLite (README "Limits", lines 70-77). The same section says FUSE slows heavy `node_modules` I/O and that the container filesystem is held in memory. Both are from source and not yet measured.

### 2. Timings: not yet measured

No container ran, so the first sync, the re-sync after one file edit, and cold or warm `npm i` have no numbers. What the timings will include, from source:

- **Container connect.** `ContainerBackend.connect()` starts the container, intercepts egress, probes health, authenticates, then POSTs `/connect` and upgrades to a WebSocket (`dist/backends/container/index.js:215-312`). The connect timeout defaults to 30 s (`:147-156`).
- **Push before each command.** The DO pushes once before every container `exec` (`#shellFor` → `#pushForExec`, `dist/index.js:8725-8736`). So the "first sync" is the push of the whole tree on the first exec, and a "re-sync" is the push of everything past the push cursor.
- **Pull after each command.** The pull runs through `pull: (runtimeId) => this.#pullForExec(...)` (`:8756`, `:8763`).

### 3. If the DO writes during a running container command, which version wins on pull-back? The container wins for a file both sides wrote (from source; a test is written but not yet run)

Sequence: the DO pushes, spawns the command, and pulls after the command. A DO write made while the command is running is never pushed to the container. Push happens only before spawn (`dist/index.js:8731` and then `:8736`).

On pull-back, `pullOnceImpl` (`dist/index.js:6824`) fetches the container's changes after the fetch cursor and applies them with `applyChanges(..., {source: "upstream"})`. What `applyOne` (`dist/index.js:5147`) does with each case:

| Case                                                 | Result on pull-back                                                     | Why                                                                                                                                                                                                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A file both the DO and the container wrote           | **The container's version wins** and silently overwrites the DO's write | An upstream file entry is skipped only when `alreadyApplied` holds, meaning it has the same manifest hash (`:5149-5150`, `:5644`). Nothing compares it with DO writes made after the push cursor. `applyFileEntry` overwrites (`:5198`). |
| A file only the DO wrote                             | **The DO's version survives**                                           | `fetchChanges` returns only paths the container changed.                                                                                                                                                                                 |
| A file the container deleted after the DO rewrote it | **The DO wins**: the delete is skipped                                  | `tombstoneIsStale` (`:5591-5610`) skips a delete when the live node, or anything under it, has a rev past the push cursor that this pull did not mint.                                                                                   |

"Resuming an incomplete sync" (README lines 685-705) covers recovery, not conflicts:

- The fetch cursor is durable, and the next complete `pull()` covers the pending commands.
- If the container was replaced before its files were pulled, `pull()` rejects with `ESYNC_LOST` (`dist/index.js:8424`).

**Implication for I2.** Computer does not prevent a container result from overwriting a Workspace write made after the command started. Raiden has to enforce I2 itself, with an exec lock that blocks DO-side writes to the Workspace while a container command runs, or the reverse. The lock's direction is still an open decision in the plan.

The live test `/s/:name/race` is written. It:

1. Seeds `race-both.txt` and `race-deleted.txt` with `base`.
2. Runs `sleep 6 && echo container > race-both.txt && rm race-deleted.txt` on the container.
3. Two seconds later, has the DO write `do` to `race-both.txt`, `race-do-only.txt` and `race-deleted.txt`.
4. After the command, reads all three back.

The predicted result is `race-both = container`, `race-do-only = do`, and `race-deleted` present with `do`. The test is not yet run.

### 4. Can a browser reach a dev server port in the container through the Worker? Yes, as a Worker → DO → container proxy (from source; not yet measured)

- `WorkspaceContainerAPI.fetchPort(port, input, init)` is `ctx.container.getTcpPort(port).fetch(input, init)`, and `port(port)` returns the raw `getTcpPort` fetcher (`dist/backends/container/index.js:804-811`). It throws if the container has exited.
- The spike's `preview` route strips `/s/:name/preview/:port` and forwards the rest to `fetchPort` from the DO. The `dev` route starts `npx vite --host 0.0.0.0 --port N --strictPort` as a long-running container `exec` that is never awaited.

Open points, not yet measured:

- Whether the Vite HMR WebSocket upgrade passes through `getTcpPort().fetch`.
- Whether Vite's absolute asset paths need `base` set to the preview prefix.
- What keeps the container alive while a dev server runs with no other exec.
- How a long-running exec interacts with the per-backend exec serialization and the post-exec pull.

## Finishing

1. Set `CLOUDFLARE_API_TOKEN` and have Docker, or a prebuilt image in a registry, so wrangler can build the Dockerfile.
2. In `work/spikes/s1`, run `npx wrangler deploy` (Worker `raiden-spike-s1`).
3. Against the deployed URL, run:
   1. `clone`
   2. `exec?backend=container&cmd=npm i` twice: once on a fresh container, which is cold, then again after `rm -rf node_modules`, which is warm
   3. `exec?backend=container&cmd=CI=1 npm test`
   4. an edit through `exec?backend=shell` followed by a container `exec` (re-sync)
   5. `race`
   6. `dev/5173` then `preview/5173/`
   7. `kill` then a container `exec` (files survive the container being replaced)

   Repeat each timing at least three times and keep the spread.

4. Run `npx wrangler delete raiden-spike-s1` and delete the container application.
