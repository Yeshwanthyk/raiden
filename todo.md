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

### Private Captain skills

- [x] Compare ky’s usage counters, restricted review after substantive turns, version history, pinning and stale-skill handling. Its specialists share skills.
- [ ] Keep owner-installed skills separate. Store learned skills and versions under the Captain identity. Check both prompt discovery and direct name lookup. Exclude other Captains, children, forks and standalone Threads.
- [ ] Count successful uses, review useful turns once, patch an existing skill first and avoid recursive reviews. Protect pinned and owner-written skills. Support inspect, undo and deletion.

### MCP for Claude Code and T3 Code

- [x] Inventory the six inbound tools. The HTTP endpoint uses Cloudflare Access. Creation currently makes a root Thread and listing omits the hierarchy.
- [ ] Try a CLI stdio bridge that reuses Access login. Verify initialization, discovery, authentication failure and reconnection in both clients.
- [ ] Support Captain and Thread creation, crew filtering, progress, explicit call-bound answers and settlement. Test retry keys and conflicts. Restrict outbound tool access before exposing run_code.

### Automations, discuss last

- [ ] Decide the smallest useful schedule with the owner. Scotty supports calendar, interval and event triggers. Start the discussion with one time zone, one recurring prompt and one existing Captain or Thread.
- [ ] Agree on delivery, pause, run now, missed runs, overlapping work and cancellation before implementation.

## Continuing checks

- [ ] Extend the [regression ledger](formal/crew/README.md) as historical bugs gain generated tests. Keep negative controls and replay after eviction.
- [ ] Measure end-to-end orchestration separately from the local `pnpm sim:crew` workload. Record cold start, model turns, RPCs, sandbox waits and tail latency.
