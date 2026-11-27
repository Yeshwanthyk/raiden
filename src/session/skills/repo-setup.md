Make this repository install, test and preview in raiden's sandbox without anyone working it out again.

raiden runs `.agents/setup` from `/workspace` before the first container or serve call, after a sandbox restart, and after `.agents/setup`, a lockfile, a Node version file or `.gitmodules` changed. Without that file it runs one strict install from the lockfile. The sandbox runs as root, and everything outside `/workspace` is lost when it restarts.

1. Inspect the version files, lockfiles, `.gitmodules`, CI workflow, README and services. Prefer what CI runs. If a strict install from the lockfile is enough, say so and write no script. List any secret the repository needs. Never invent one.
2. Write `.agents/setup`: bash, `set -euo pipefail`, mode 755, safe to run again. Order: toolchain, submodules, strict dependencies, generated code, services.
   - Submodules: `git submodule update --init --depth 1`. Public ones only, because the sandbox holds no token.
   - Exported variables do not reach later commands. Link tools into `/usr/local/bin` and put settings in config files.
   - Services such as a database start detached. The app's dev server belongs to serve and `.agents/preview`, so leave it out, or skip it when `RAIDEN=1`.
   - It must not change tracked files. raiden names the ones it changed.
   - It has 10 minutes.
3. Write `.agents/preview` only if the repository has a web app: bash, mode 755, one foreground `exec` that listens on `$HOST` and `$PORT`.
4. Keep caches outside `/workspace`. Small ignored files in `/workspace` are saved with the checkout.
5. Prove it: run any command with the container tool and read its setup output, run `./.agents/setup` again and see it finish quickly, run the repository's own check, then start the preview with serve.
6. Run `git status` and confirm that only the files you meant to add are there.
7. When it fails, read its output, look into it with `setup: "skip"`, fix the cause and run it again. Never loosen a strict install to get past an error.
8. Report what ran, what you did not prove, and any missing secret. Offer to open a pull request with the files.

The pinned Node from `.nvmrc`, checked against Node's published checksums:

```bash
node_version="$(tr -d '[:space:]v' < .nvmrc)"
if [[ "$(node --version 2> /dev/null || true)" != "v${node_version}" ]]; then
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) echo "No Node build for $(uname -m)" >&2; exit 1 ;;
  esac
  archive="node-v${node_version}-linux-${arch}.tar.gz"
  dist="https://nodejs.org/dist/v${node_version}"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "${dist}/${archive}" -o "${tmp}/${archive}"
  curl -fsSL "${dist}/SHASUMS256.txt" -o "${tmp}/SHASUMS256.txt"
  (cd "$tmp" && grep "  ${archive}\$" SHASUMS256.txt | sha256sum --check --strict --quiet)
  mkdir -p "/opt/node-v${node_version}"
  tar -xzf "${tmp}/${archive}" -C "/opt/node-v${node_version}" --strip-components=1
  for bin in node npm npx corepack; do
    ln -sfn "/opt/node-v${node_version}/bin/${bin}" "/usr/local/bin/${bin}"
  done
fi
```
