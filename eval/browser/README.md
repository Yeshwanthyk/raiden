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
