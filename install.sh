#!/bin/sh
# Installs the raiden CLI from source:
#   curl -fsSL https://raw.githubusercontent.com/Yeshwanthyk/raiden/main/install.sh | sh
# Run from inside a checkout, it installs that checkout instead of cloning.
# RAIDEN_HOME picks the checkout (default ~/.raiden); RAIDEN_INSTALL_DIR the bin folder (default ~/.local/bin).
set -eu

repo=${RAIDEN_REPO:-https://github.com/Yeshwanthyk/raiden.git}
dir=${RAIDEN_INSTALL_DIR:-$HOME/.local/bin}
case $0 in
  *install.sh) here=$(cd "$(dirname "$0")" 2>/dev/null && pwd || echo "") ;;
  *) here="" ;;
esac

need() {
  command -v "$1" >/dev/null || { echo "raiden needs $1: $2" >&2; exit 1; }
}

need git "https://git-scm.com"
need node "https://nodejs.org (22.18 or newer)"
need pnpm "corepack enable, or npm install -g pnpm"

major=$(node -p 'process.versions.node.split(".").map(Number).reduce((a, b, i) => i < 2 ? a * 1000 + b : a)')
if [ "$major" -lt 22018 ]; then
  echo "raiden needs Node 22.18 or newer; this is $(node --version)" >&2
  exit 1
fi

if [ -n "$here" ] && grep -q '"name": "raiden"' "$here/package.json" 2>/dev/null; then
  home=$here
else
  home=${RAIDEN_HOME:-$HOME/.raiden}
  if [ -d "$home/.git" ]; then
    git -C "$home" pull --ff-only
  else
    git clone --depth 1 "$repo" "$home"
  fi
fi

(cd "$home" && pnpm install --frozen-lockfile)

mkdir -p "$dir"
cat > "$dir/raiden" <<EOF
#!/bin/sh
exec node --experimental-strip-types --no-warnings "$home/cli/launch.ts" "\$@"
EOF
chmod 755 "$dir/raiden"

echo "Installed raiden to $dir/raiden (source in $home)"
case ":$PATH:" in *":$dir:"*) ;; *) echo "Add $dir to your PATH." ;; esac
command -v cloudflared >/dev/null || echo "raiden needs cloudflared: brew install cloudflared"
command -v gh >/dev/null || echo "raiden needs gh: brew install gh"
echo "Then run: raiden init --name raiden-<you>"
