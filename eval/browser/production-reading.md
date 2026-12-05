# Reading mode on a production build

Use a disposable Linux x86-64 container and checkout, with loopback port 5180 free. This opt-in check builds the real React entry with Vite's production pipeline, with reading mode enabled. Its only backend is the existing synthetic reading-history fixture running in local workerd. There is no login, deployment, remote binding or Vite development server. Use a separate checkout: the Cloudflare build plugin writes `.wrangler/deploy/config.json`.

From the root:

```sh
./.agents/setup
pnpm exec playwright-core install --with-deps --only-shell chromium
mkdir -p work/tb
curl -fsSL https://raw.githubusercontent.com/tinybrowser-dev/tinybrowser/b33fff354be84ec0ff3412e5298550b16440cc95/install.sh -o work/tb/install.sh
# Inspect the installer first. It verifies the archive against the release manifest.
TINYBROWSER_VERSION=0.0.16 TINYBROWSER_INSTALL_DIR="$PWD/work/tb/bin" sh work/tb/install.sh
TB="$PWD/work/tb/bin/tinybrowser" eval/browser/production-reading.sh
```

If the kernel cannot support Tinybrowser's sandbox, set `ISOLATED_NO_SANDBOX=1` **only inside a disposable isolated container**. Each run leaves its bundle, fixture log and disposable profile in `work/reading-*/`. The runner stops the local server and daemon on exit.

The driver adapts PR #79's reading assertion: press `k` until the earlier-turns button has focus, verify the line count is unchanged, then press Enter and require more lines. On `27f5978` Chromium passed. Tinybrowser 0.0.16 (sandbox disabled in the test container) timed out waiting for the button after 10 seconds: `#root` had zero children, so keyboard behavior there was not testable. The server returned 200 for the entry bundle and runtime; that does not identify why mounting failed. The runner exits nonzero on that failure.

To include agent-browser in the same built-UI run, install its pinned CLI and export `AGENT_BROWSER_EXECUTABLE_PATH` as in [the comparison](README.md#what-about-agent-browser) first. The script runs its click and keyboard drives before the Playwright/Tinybrowser probe. Both CLI drives passed with Chromium 159.0.8154.6. Only the final Tinybrowser probe failed.
