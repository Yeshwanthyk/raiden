# Decisions

Settled choices. Code that disagrees is wrong; change this file first to change a choice.

- Name: raiden (repo and CLI).
- Architecture: one Session DO per chat holds PiHarness and a `@cloudflare/computer` Workspace in the same SQLite. Containers are disposable exec backends. A Home DO holds the session index, projects and vault.
- Agent pushes only to `raiden/<session>`.
- Lint: oxlint 1.94 with tsrs (type-aware + typeCheck), `@cloudflare/oxlint-config`, landmines, vendored anti-slop (with Effect rules), raiden rules.
- Effect 4.1.5, vendored at `vendor/effect`, checked by `pnpm vendor:check`.
- Package manager: pnpm.
