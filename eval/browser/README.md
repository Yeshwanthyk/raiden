# Tinybrowser verification spike

Keep Chromium for Raiden sign-off. Tinybrowser 0.0.16 installed locally and drove a small interactive inbox with the same Playwright assertions, but it could not mount Raiden's reading fixture. Do not point the unsandboxed daemon at untrusted pages.

## Repeat on Linux x86-64 in a disposable container

Tested at Raiden `27f597840d1dfa800bd11357cc4e8e61168f964b`, Playwright Core 1.65.1. From the repository root after applying this spike:

```sh
./.agents/setup
pnpm exec playwright-core install --with-deps --only-shell chromium
mkdir -p work/tb
up=$(mktemp -d) # outside the Vite project; upstream has a large test tree
git clone --depth 1 --branch v0.0.16 https://github.com/tinybrowser-dev/tinybrowser.git "$up"
test "$(git -C "$up" rev-parse HEAD)" = b33fff354be84ec0ff3412e5298550b16440cc95 || exit 1
# Inspect install.sh, LICENSE, NOTICE and src/cli.rs before running.
TINYBROWSER_VERSION=0.0.16 TINYBROWSER_INSTALL_DIR="$PWD/work/tb/bin" sh "$up/install.sh"
pnpm exec vite --config .agents/skills/verify-raiden/fixtures/reading/vite.mjs --host 127.0.0.1 --port 5180 --strictPort
```

The [pinned installer](https://github.com/tinybrowser-dev/tinybrowser/blob/b33fff354be84ec0ff3412e5298550b16440cc95/install.sh) checks the release archive against the same release's SHA-256 manifest, not an independent signature. The project is MIT; [NOTICE](https://github.com/tinybrowser-dev/tinybrowser/blob/b33fff354be84ec0ff3412e5298550b16440cc95/NOTICE) lists third-party terms. No binary is redistributed here.

In a second shell, same directory:

```sh
node eval/browser/baseline.mjs
node eval/browser/reading.mjs
export XDG_DATA_HOME="$PWD/work/tb/profile"
tb=work/tb/bin/tinybrowser
# Try without --no-sandbox first. This isolated VM refused the renderer
# handshake because the kernel did not enforce Landlock.
endpoint=$($tb daemon start --profile spike --no-sandbox) || exit 1
trap '$tb daemon stop --profile spike' EXIT
export TINY_CDP=$(printf '%s' "$endpoint" | node -pe 'JSON.parse(require("fs").readFileSync(0)).url')
node eval/browser/baseline.mjs
node eval/browser/reading.mjs # expected to fail on the tested release
```

Exit the second shell to stop the daemon; stop Vite with Ctrl-C. Remove the temporary clone when finished. The fixture worker uses synthetic data; neither task requires an account or a dev deployment.

## Observed

- **Inbox:** both filtered sessions, sent a follow-up and proved it appeared only in the intended thread. Both saved 800×600 screenshots under `work/browser/`. They were not pixel-equivalent: ImageMagick `compare -metric AE` counted 33,990 differing pixels out of 480,000; the sidebar measured 332.81 CSS px in Chromium and 336.14 in Tinybrowser. Not a substitute for a Chromium golden image.
- **Real React reading UI, fixture backend:** Chromium revealed earlier messages and increased the reading-line count. Tinybrowser timed out waiting 10 s for the fold button. On a separate diagnostic load Playwright reported `Limit` fetching Vite's optimized `effect.js`; `#root` had zero children. This does not establish a production bundle limit or failure on every app.
- **Packaging:** Tinybrowser executable 18,652,000 bytes versus 282 MiB installed headless-shell directory (Chromium 159.0.8154.6). These are installed footprints, not transfer sizes or RAM. Chromium also needed system libraries in this VM. No reliable peak RSS or CPU comparison collected.

Five alternating Chromium/Tinybrowser pairs on one Linux vCPU, two navigations per fresh browser process, already-running Vite. Milliseconds, median (min–max). First navigation is process-cold, not disk- or server-cold. Task timer covers navigation, locators, assertions and screenshot write, excludes launch and CDP attachment. Profiles/OS caches not cleared.

| Inbox task                    |      Chromium |      Tinybrowser |
| ----------------------------- | ------------: | ---------------: |
| First navigation              | 730 (699–867) | 1368 (1250–1378) |
| Second navigation in same tab | 532 (516–582) |    708 (687–751) |

All 20 inbox drives passed. These timings describe this driver and workload only; no profiling or engine-wide speed claim. The smaller install is useful for experimenting with trusted, simple documents, but neither the measured interaction times nor the real UI result justify changing the existing verifier.

## What about agent-browser?

**Use agent-browser for exploratory checks when a shell is the interface. Keep Playwright as the regression verifier.** [Vercel Labs agent-browser v0.45.0](https://github.com/vercel-labs/agent-browser/tree/f0a98351ec920bd826b22c98dacf8414f04b9832) (Apache-2.0) is a driver, not a competing rendering engine. Its native CLI talks to a session daemon over successive shell commands; the daemon drives Chromium over CDP. `snapshot -i` gives an agent named controls and refs to act on. Take a fresh snapshot after a state change; a successful click alone proves nothing about the resulting data. Our assertions still read message contents and count reading lines. No LLM was in the loop.

Use the same disposable Linux checkout, Playwright install and loopback Vite fixture above. From a second shell:

```sh
eval/browser/agent-browser/install.sh
export AGENT_BROWSER_EXECUTABLE_PATH="$HOME/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"
"$AGENT_BROWSER_EXECUTABLE_PATH" --version
node eval/browser/agent-browser/run.mjs
RAIDEN_READING_ORIGIN=http://127.0.0.1:5180 node --test .agents/skills/verify-raiden/scripts/reading-history.test.mjs
```

The installer uses its own npm lock under `work/agent-browser`; it neither installs a global tool nor downloads a second Chrome. We explicitly selected the same headless-shell executable as Playwright (159.0.8154.6), not agent-browser's default Chrome discovery. Each run starts with a temporary home and named session, uses only fixed loopback fixture URLs, and closes the daemon in `finally`. Inbox data is in-page only; the reading fixture feeds synthetic history over a real WebSocket. No accounts or live services. Stop Vite before [running the built-UI comparison](production-reading.md).

| Native CLI drive                                                                      | Result | CLI calls | Interactive snapshots | Snapshot stdout (UTF-8 bytes) |
| ------------------------------------------------------------------------------------- | ------ | --------: | --------------------: | ----------------------------: |
| Filter inbox, submit via Enter, switch away and back; assert both exact message lists | Pass   |        18 |                     6 |                         1,554 |
| Real reading UI: click fold ref, require additional lines                             | Pass   |        10 |                     1 |                         1,213 |
| Reload real UI: press `k` to focus fold without expanding; Enter reveals more lines   | Pass   |        33 |                     1 |                         1,213 |

Counts are from one Vite run, per task, including opens, waits, assertions that call the CLI, screenshots, and the deliberate bad-ref click in each reading drive. Excludes the final `close`; counts are neither model turns nor tokens. Each unknown ref returned status 1 and `Unknown ref: e999999`. Screenshots are written under `work/browser/agent-*.png` and checked for 800×600 dimensions, not treated as visual approval. The reading drives also passed against the **production-built local UI** (1,204 and 1,210 snapshot bytes respectively). Tinybrowser still left the root empty there; its failure was not confined to the Vite development server.

**Coverage limits:** Playwright's existing Chromium suite additionally passed folded, earlier-history, and gap/retry keyboard boundaries. The CLI probe covers only the fold, not retry, scroll anchoring, or the rest of the app. No conclusion about untrusted browsing, production latency, memory savings, model success rates or total tokens. We do not compare CLI wall time to the earlier engine timings: they exclude launch, whereas this workflow spawns commands, takes snapshots and performs different assertions. Same engine does not imply identical launch settings, focus state or pixels.
