# Settled Decisions

Non-derivable judgments and external constraints that code and tests alone cannot express:

- **No fakes for proof**: local/dev parity uses one real Worker entrypoint; live-provider, container, and eviction claims count as proven only on `raiden-dev` (or `raiden-eval` for experiments).
- **Scoped I4 token-isolation exceptions**: Sessions never read vault tokens directly (`raiden/no-proxy-token` enforces this). Scoped exceptions exist only for the Claude provider bridge and dev-only probe tooling.
- **Route precedence**: `*.yeshyendamuri.dev/*` belongs to `scotty` — never edit `scotty`; raiden uses explicit hostnames and separate preview zones where needed.
- **Preview cookie-tossing**: previews share the preview zone and accept same-site risk unless deployed on a separate zone.
- **No snapshots**: workspaces/containers are not snapshotted; recovery relies on deterministic replay and git state. Box pull-back carries overwrite risk when concurrent edits occur.
- **Crew prompt rules**: subagent/crew behavioral boundaries that cannot be mechanically checked stay minimal in prompt templates rather than sprawling docs.
