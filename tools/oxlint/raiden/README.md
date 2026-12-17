# Raiden lint rules

Run `pnpm lint` to check production code and `pnpm test:rules` to exercise the plugins.
Each Raiden rule needs both passing and failing cases in [index.test.ts](./index.test.ts).
[oxlint.config.ts](../../../oxlint.config.ts) selects the paths where each rule runs.

| Boundary             | What Oxlint checks                                                                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser imports      | UI, protocol and shared modules may load UI, protocol, approved shared modules and vendored assets. Node built-ins and Cloudflare runtime modules stay on the server. Use `import type` for erased dependencies. |
| HTTP                 | UI code uses the protocol client. Session code receives a scoped fetcher. Direct references to global `fetch` in either area fail lint.                                                                          |
| Privileged calls     | The GitHub and MCP proxies own their respective Home calls. Only the Worker loads the owner MCP entrypoint. Session must supply a session ID for proxy bindings and tool discovery.                              |
| Durable storage      | A `transactionSync` callback must complete synchronously. Move asynchronous work outside the transaction and recheck any state that may have changed.                                                            |
| Replay               | Folds take time from events. Ambient clocks, randomness, timers and I/O can change the result of replay.                                                                                                         |
| Decoding and Effects | Decode JSON through Schema. Return Effects to the runtime and use the typed failure channel in generators.                                                                                                       |

When sharing another browser-safe module, add it to `sharedBrowserModules` in
[imports.ts](./imports.ts). The same list brings its imports under lint.

These checks follow local constant aliases and static keys. They cannot prove that a
runtime ID belongs to the caller, a callback imported from another file completes
synchronously, or an arbitrary dynamic import is safe. Keep the proxy authorization,
replay, transaction and bundle checks that exercise those behaviors.
