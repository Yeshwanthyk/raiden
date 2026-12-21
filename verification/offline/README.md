# Offline reader checks

From the repository root with dependencies installed, run `bash verification/offline/run.sh`.
It builds the app (`pnpm build`), serves the built Worker locally with `wrangler dev`, and drives
real Chromium and WebKit against it. Evidence lands in `work/offline/evidence` (git-ignored):
`results.json`, per-engine screenshots and the server logs.

The run starts three servers on the same port so the browser keeps one origin and one IndexedDB:

- `allowed` — `ACCESS_EMAILS=local@localhost`, the app works.
- `denied` — `ACCESS_EMAILS=someone-else@localhost`, so `/api/health` and the page request answer a
  real 401. This is the Access refusal path, not a mock.
- `failing` — `RAIDEN_DEV=1` beside `ACCESS_AUD`, which makes the Worker answer every request 500.
  This stands in for a key outage: a 5xx must keep saved copies.

Checks, per engine: service worker ready, sidebar list cached, Box snapshot event saved, iOS bridge
snapshot shape, offline cold restart served by the service worker with a new document, saved chat
reader (no composer, saved time), restored reading position, pin while offline, saved Box reader,
saved list on `/`, reconnect to fresh state, no page errors while connected, refusal clears the
saved database, and a 5xx keeps it.

`node verification/offline/races.mjs` starts the dev server and drives the storage rules directly
through `src/ui/offline.ts`: saves through the contract, a clear blocking a stale save, a second tab
clearing, disable clearing pins, pins surviving eviction, an account switch wiping, clamped reading
position, the iOS bridge snapshot plus clear, and expiry.

Playwright browsers are needed once: `npx playwright-core install chromium webkit` and
`npx playwright-core install-deps chromium webkit`.

Both scripts use disposable browser contexts and no real user data.
