# Feed implementation checks

From the repository root with Node 24 and project dependencies installed, run `bash verification/feed/run.sh`. This installs the pinned verification tools in ignored `work/feed/tools` and bundles the production feed store and protocol. No app credentials or network MCP calls are needed. Set `CASES` or `RUNS` to change the default 500 Hegel cases or 5,000 Jazzer executions. Both use seed 48397. Jazzer keeps its evolving corpus there, so copy the corpus to replay a campaign.

- Hegel drives sequences of 1–40 operations against the real review handler, checking the expected card status, version, edited draft and external writes after each response. The adapter uses Node SQLite, with the MCP endpoint and durable storage sync under test control. Restart means reopening the store over that database.
- Separate tests suspend a read while an edit, close, replacement or deletion wins. Others revoke access during confirmation, lose a receipt after a write, reopen the store mid-delivery, or deliver a snooze alarm twice. Check Worker behavior separately with `pnpm vitest run --project contract src/home/automations.test.ts -t 'MCP Desk'`.
- Jazzer instruments the production bundle and mutates raw review requests, including deeply nested arguments. It checks that rejected requests leave the card unchanged, that applying uses saved data, and that replay cannot send twice. A crash artifact can be replayed from the tool directory with `node_modules/.bin/jazzer fuzz.cjs -i feed-boundary -- ./crash-<hash>`.
- The timing probe reads and serializes the first 100 cards across 641 stored rows after 20 warmups. It measures 100 calls in memory, excluding Worker transport, rendering and remote tool latency.

The bounded scheduler and review models live in [formal/feed](../../formal/feed). Their guarantees apply to those transitions. They cannot guarantee exactly-once delivery by a remote application.
