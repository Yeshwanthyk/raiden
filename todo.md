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

### MCP for Claude Code and T3 Code

- [x] Inventory the six inbound tools. The HTTP endpoint uses Cloudflare Access. Creation currently makes a root Thread and listing omits the hierarchy.
- [ ] Try a CLI stdio bridge that reuses Access login. Verify initialization, discovery, authentication failure and reconnection in both clients.
- [ ] Support Captain and Thread creation, crew filtering, progress, explicit call-bound answers and settlement. Test retry keys and conflicts. Restrict outbound tool access before exposing run_code.

### Simple automations, discuss before building

- [ ] Decide the smallest useful schedule with the owner. Scotty supports calendar, interval and event triggers. Start the discussion with one time zone, one recurring prompt and one existing Captain or Thread.
- [ ] Agree on delivery, pause, run now, missed runs, overlapping work and cancellation before implementation.

### Rune desktop app with web parity

After MCP and automations, evaluate [Rune](https://github.com/anomalyco/rune) as the desktop shell. Keep the web app as the single source of truth for every screen and interaction.

- [ ] Pin a [Rune revision](https://github.com/anomalyco/rune/tree/dev) and prove that a desktop window can host the deployed Raiden web app unchanged. Test Cloudflare Access sign-in, session reconnects, file uploads, preview origins and keyboard focus on a real desktop.
- [ ] Load the same web release and verify its build ID. Keep React routes, components, styles, assets and session logic in the web app. Limit native code to window management and OS integration. If the shell requires a second UI, stop and discuss the tradeoff before porting any screens.
- [ ] Run the same scripted flows against web and desktop with identical data, fonts, viewport, scale and theme. Cover Desk answers, crew settlement, project-free and GitHub chats, previews and settings. Compare actions, resulting state, accessibility and light and dark screenshots of the content area.
- [ ] Block releases on version mismatches, missing flows or unexplained differences. Review visual changes side by side and keep any approved platform differences limited to native window controls.

### Private Captain skills

- [x] Compare ky’s usage counters, restricted review after substantive turns, version history, pinning and stale-skill handling. Its specialists share skills.
- [ ] Keep owner-installed skills separate. Store learned skills and versions under the Captain identity. Check both prompt discovery and direct name lookup. Exclude other Captains, children, forks and standalone Threads.
- [ ] Count successful uses, review useful turns once, patch an existing skill first and avoid recursive reviews. Protect pinned and owner-written skills. Support inspect, undo and deletion.

## Continuing checks

- [ ] Extend the [regression ledger](formal/crew/README.md) as historical bugs gain generated tests. Keep negative controls and replay after eviction.
- [ ] Measure end-to-end orchestration separately from the local `pnpm sim:crew` workload. Record cold start, model turns, RPCs, sandbox waits and tail latency.
