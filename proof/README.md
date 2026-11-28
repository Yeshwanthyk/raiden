# Combined reading verification

Tested source: 6c79ce2b5a23360bfc3e4a34f734feb3773df562. Includes merged #53 and #56 (c88e42ab538a86c0256c8125f64fae38d59192ef is an ancestor).

Run `pnpm exec playwright-core install --with-deps chromium`. Start standalone local Worker with `RAIDEN_OFFLINE=1 pnpm dev --host 0.0.0.0 --port 5174 --strictPort`; copy `.dev.vars.example` to `.dev.vars` if missing. Through POST /api/sessions create three fixture sessions: reading-alpha, reading-beta (kind captain), reading-child (kind session, parent reading-alpha), repo Yeshwanthyk/raiden and any nonempty text, each with its own Idempotency-Key. Stop that Worker before `node seed.mjs` (run from repository root with script path adapted to its downloaded location); restart Worker afterwards. `node combined.mjs` drives the actual Chat route, real WebSocket history, settings and keyboard controls.

The fixture explicitly seeds persisted pi entries offline. It does not mock HTTP, WebSocket, UI components, or model responses; no model invocation/container behavior is claimed. These are local containerless clone-failed sessions. Screenshot/JSON record the actual UI behavior, not an eval or production-owner conversation.

Assertions: Ctrl+Enter and Meta+Enter each append one quoted passage/note to existing A draft. Cancel leaves draft unchanged. i permits literal typing; Escape restores focused passage. J/K to B and back preserves both notes, scrollTop=912 and paragraph 21. B draft remains its sentinel. H/L remain reserved. Collapsed work-log row is a stop; native Enter expands/collapses. Crew j/h returns focus, Crew Enter navigates child. Reading last paragraph then viewport shrink retains scrollTop=8652 with 289px below (no auto-repin). Zero page errors.

PNG captured after round trip with both notes and restored paragraph 21. Seed/setup scripts are verification scaffolding, not product source.
