# Raiden

## Current release

- [x] Screen new child questions in the parent. The owner answers escalations directly. Only explicit answers resolve the current call.
- [x] Batch Captain settlements, refuse active or waiting trees, reopen on fresh activity and check replays.
- [x] Refresh provider pins, keep pi-durable at 1.10.0 and remove NitroUI while keeping responsive web.
- [x] Wait for short workspace contention during preview setup and launch. Distinguish unavailable repositories, share overlapping starts and cancel abandoned waits.
- [ ] Verify a live preview during a real build and pull on raiden-eval. Check restart, cancellation, timeout and recovery on a slow sandbox.

## Project-free Threads and Captains

- [x] Compare ky-durable and use a persistent workspace independent of GitHub.
- [x] Allow a workspace without a project in Home, the API, CLI and new chat picker. Give Captains a default name and group unassigned Threads without creating a fake repository.
- [x] Start directly in a ready, empty workspace. Preserve separate Session storage, inherit the mode in children and retain attachment, report, question and settlement behavior.
- [x] Omit repository instructions, setup, GitHub, PR, diff, shipping and repo-bound Box operations. Test first turn, delegation, reload, fork and old repository sessions.
- [x] Check MCP create and retry with omitted or null repo, explicit Desk replies after eviction, paged fork copies and the picker in light and dark modes on desktop and phone widths.

Use **No project**, `raiden new "prompt"` or `raiden new --captain "prompt"`. A fork copies files. Each child starts empty.

## Next, in order

Ship each finished feature in its own tested PR. Stack it on an open dependency so the diff covers only that feature.

### Local Raiden and Bedrock

- [x] Start the existing app and pi-durable harness on loopback with persistent local storage and remote Cloudflare bindings disabled. Resume a Thread after restarting the server.
- [x] Connect Bedrock once by region and key. Use the shared picker for Claude and GPT-OSS. Exercise both transports and Captain delegation in both runtime configurations with intercepted requests.
- [x] Exercise a local Ollama-compatible text stream from Settings through the composer.
- [ ] Verify live inference with an owner-configured Bedrock key and a real installed Ollama model. Keep credentials and state separate between environments.

### Full native Rune desktop with Raiden’s web design

Build the entire desktop interface in [Rune](https://github.com/anomalyco/rune). Raiden’s current web app defines how every screen looks and behaves. Rune owns layout, text, drawing, input, scrolling and animation. Keep the web app supported alongside native Rune. Offer the full web app in a separate WebKit view. Count a feature toward native parity only when Rune renders and handles it.

- [x] Pin Rune and connect the macOS client to the deployed evaluation Worker with Cloudflare Access. Keep loopback as a development URL on the same protocol.
- [x] Share sidebar status and Captain identity with web. Use the web SVGs, palettes, portraits and animated mascot. Check the macOS title bar in a real window.
- [x] Add the native composer, attachment strip, upload, chat stream, open Desk questions, model choices, per-thread drafts and full web view.
- [x] Choose a server on launch, sign in through Cloudflare per server and switch from the sidebar. Keep drafts, attachments and late replies isolated across servers.
- [x] Render streaming and completed Markdown replies in Rune. Match web typography, spacing and code blocks, and keep original Markdown available to copy.
- [x] Package a Finder-launchable app in Applications with a bundled client and server-local recent chats.
- [x] Remove the page animation between web chats, index crews per snapshot and build initial session lists in one pass.
- [x] List live Boxes in the Rune sidebar and open each Box or create a new one in the embedded web app.
- [x] Share web tool summaries and exit status with Rune. Expand commands, output and patches inline and open the full web chat for longer output.
- [ ] Measure live Rune switches including transport, reconnects and streaming. Compare cold and repeat navigation with web.
- [ ] Verify interactive Cloudflare login in both clients, WebKit popups, downloads, credential expiry and authenticated previews on the live host.
- [ ] Match the full web sidebar and composer, including settled trees, keyboard commands, project search, effort controls, attachment lightbox, rich message history and queued edits.
- [ ] Capture the current React app in light and dark modes at matching window sizes. Use the same fixtures for loading, streaming, empty, error, waiting and settled states. Preserve the existing layout, typography, line wrapping, spacing, colors, shadows, icons, avatars and motion.
- [ ] Share one set of design tokens and assets. Start with [app.css](src/ui/app.css), [motion.tsx](src/ui/motion.tsx), [theme.ts](src/ui/theme.ts) and [icon.tsx](src/ui/icon.tsx). Generate Rust and CSS values together and fail CI on stale output.
- [ ] Test the same Rune views on native desktop and [web via WebAssembly](https://github.com/anomalyco/rune/blob/dev/WEB.md). Keep React as the web client and compare both builds against it.
- [ ] Cover the remaining screens and flows, including project-free and GitHub chats, Captains, crew settlement, diffs, PRs, previews and settings. Check Cloudflare Access, reconnects, uploads, preview isolation, keyboard focus, selection, clipboard, accessibility and reduced motion on real devices.
- [ ] Replay identical actions on each build. Compare resulting state, accessibility trees and screenshots with the same data, fonts, scale, viewport and theme. Block releases on missing behavior or unexplained visual differences. Review baseline changes side by side. Allow platform-specific window controls outside the content area.
- [ ] Measure startup time, input latency, frame times and memory with long streaming conversations and large diffs. Compare against the current web app on the same hardware.

### Raiden for iPhone and iPad

- [x] Choose and remember multiple Raiden servers. Keep each server’s Cloudflare session separate.
- [x] Open the selected server’s mobile interface for chat, Desk, attachments and Settings. Show the current host, reload and retry failures.
- [x] Load the local workspace and reach Cloudflare Access on iPhone and iPad simulators. Check the picker in light and dark modes and switch between saved servers.
- [x] Test the iPhone photo picker and image composer, recover from a 503 and forget a previously open server. Exercise Thread, Captain, Desk, Settings and New Box routes in WebKit.
- [x] Sign the iOS release with a free Personal Team and provide an install and renewal command.
- [x] Install and launch the Personal Team build on a paired iPhone.
- [x] Seed local Desk, crews and long chats. Exercise 4,020 extra rows on both simulators. Remove the duplicate header in the workspace, tighten the keyboard layout and align Desk actions.
- [x] Keep Home, Desk and Settings tabs fixed. Put chat tools in a draggable sheet on phones and move Settings section links into the header.
- [x] Support Dynamic Type in conversation and Desk text, keyboard-aware drafts, attachment previews, interactive WebKit back navigation, server context menus and selection feedback.
- [x] Share Desk swipe handling for replies, reviews and Later. Show section labels for mixed queues. Test scroll restoration and limit streaming updates to one notification per frame.
- [ ] Verify haptics, interactive back navigation and keyboard dismissal on the physical iPhone.
- [ ] When the iPhone reconnects, install the updated navigation build and finish Cloudflare sign-in. Verify authenticated sends and uploads, live reconnects, diffs, pull requests, Boxes, previews, keyboard and safe areas on hardware.

### Private Captain skills

- [x] Compare ky’s usage counters, restricted review after substantive turns, version history, pinning and stale-skill handling. Its specialists share skills.
- [ ] Keep owner-installed skills separate. Store learned skills and versions under the Captain identity. Check both prompt discovery and direct name lookup. Exclude other Captains, children, forks and standalone Threads.
- [ ] Count successful uses, review useful turns once, patch an existing skill first and avoid recursive reviews. Protect pinned and owner-written skills. Support inspect, undo and deletion.

### MCP for Claude Code and T3 Code

- [x] Inventory the six inbound tools. The HTTP endpoint uses Cloudflare Access. Creation currently makes a root Thread and listing omits the hierarchy.
- [ ] Try a CLI stdio bridge that reuses Access login. Verify initialization, discovery, authentication failure and reconnection in both clients.
- [ ] Support Captain and Thread creation, crew filtering, progress, explicit call-bound answers and settlement. Test retry keys and conflicts. Restrict outbound tool access before exposing run_code.

### Automations and run history

- [x] [MCP watches](docs/automations.md#mcp-watches) prepare editable Feed cards on changed reads. Review exact arguments before applying, snooze or close from Rune, and inspect recent history on web.

- [x] Create [scheduled tasks and checks](docs/automations.md) from Desk or a chat. Choose a Captain or Thread, time zone, daily, weekday or weekly schedule, server model and supported effort independently of chat defaults.
- [x] Let Captains and Threads manage scoped automations and inspect recent or individual runs. Support owner-only rules, expected revisions, retry keys and cancellation.
- [x] Run tasks in fresh Threads with the target project and runner. Link the result and diff through run history, pause on questions and stop a specific run.
- [x] Load the built-in `automations` skill in crews, import Markdown instructions and gate tasks on commits, activity, errors or custom JavaScript before spending tokens.
- [x] Record the saved model, actual model and reported usage. Link new Desk briefs to run history. Skip unchanged activity, avoid overlap and pause after repeated failures.
- [ ] Verify a deployed alarm and provider on raiden-eval, then check Desk delivery on physical iOS and add Rune-native controls. Consider event triggers and per-rule tool allowlists separately.

## Continuing checks

- [ ] Extend the [regression ledger](formal/crew/README.md) as historical bugs gain generated tests. Keep negative controls and replay after eviction.
- [ ] Measure end-to-end orchestration separately from the local `pnpm sim:crew` workload. Record cold start, model turns, RPCs, sandbox waits and tail latency.
