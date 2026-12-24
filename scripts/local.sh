#!/usr/bin/env bash
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT=5173

while [ $# -gt 0 ]; do
  case "$1" in
    --port)
      [ $# -ge 2 ] || { echo "raiden local: --port needs a value." >&2; exit 2; }
      PORT="$2"
      shift 2
      ;;
    --port=*) PORT="${1#--port=}"; shift ;;
    --strictPort) shift ;;
    -h|--help) echo "Usage: pnpm local [--port <port>]"; exit 0 ;;
    *) echo "raiden local: unknown argument $1. Use pnpm local [--port <port>] or pnpm local:dev." >&2; exit 2 ;;
  esac
done

case "$PORT" in
  ''|*[!0-9]*) echo "raiden local: invalid port $PORT." >&2; exit 2 ;;
esac

export RAIDEN_LOCAL=1
export CLOUDFLARE_ENV=
STATE="${RAIDEN_LOCAL_STATE:-$HOME/.local/share/raiden}"

needs_build() {
  [ -f "$ROOT/dist/raiden/index.js" ] && [ -f "$ROOT/dist/raiden/wrangler.json" ] && [ -f "$ROOT/dist/client/index.html" ] || return 0
  node -e 'process.exit(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).name === "raiden" ? 0 : 1)' "$ROOT/dist/raiden/wrangler.json" || return 0
  [ -n "$(find "$ROOT/src" "$ROOT/public" "$ROOT/index.html" "$ROOT/vite.config.ts" "$ROOT/wrangler.jsonc" "$ROOT/package.json" "$ROOT/pnpm-lock.yaml" -newer "$ROOT/dist/raiden/index.js" -print -quit 2>/dev/null)" ]
}

if needs_build; then
  echo "Building raiden for local mode..." >&2
  (cd "$ROOT" && ./node_modules/.bin/vite build) || exit $?
fi

PRIV="$(mktemp -d "${TMPDIR:-/tmp}/raiden-local.XXXXXXXX")" || { echo "raiden local: could not create a private directory." >&2; exit 1; }
WORKERD_PID=""
WATCH_PID=""
cleanup() {
  trap '' INT TERM HUP
  [ -z "$WORKERD_PID" ] || kill "$WORKERD_PID" 2>/dev/null
  [ -z "$WATCH_PID" ] || kill -KILL "$WATCH_PID" 2>/dev/null
  rm -rf "$PRIV"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
chmod 700 "$PRIV"

INFO="$(TMPDIR="$PRIV" node --experimental-strip-types --no-warnings "$ROOT/scripts/local.ts" prepare "$STATE" "$PORT" "$PRIV")"
PREP_STATUS=$?
if [ "$PREP_STATUS" -ne 0 ]; then exit "$PREP_STATUS"; fi

IFS=$'\t' read -r WORKERD CONFIG <<<"$INFO"
if [ -z "${WORKERD:-}" ] || [ -z "${CONFIG:-}" ]; then
  echo "raiden local: Miniflare did not capture a workerd config. Run pnpm local:dev to use Vite development instead." >&2
  exit 1
fi

LISTENED="$PRIV/listening"
"$WORKERD" serve --binary --experimental --socket-addr="entry=127.0.0.1:$PORT" --external-addr="loopback=127.0.0.1:9" "$CONFIG" &
WORKERD_PID=$!

(
  trap '' INT TERM HUP
  while kill -0 "$WORKERD_PID" 2>/dev/null; do
    if nc -z -w 1 127.0.0.1 "$PORT" >/dev/null 2>&1; then
      : > "$LISTENED"
      rm -f "$CONFIG" "$CONFIG.tmp"
      echo "Local: http://127.0.0.1:$PORT/"
      exit 0
    fi
    sleep 0.05
  done
) &
WATCH_PID=$!

STATUS=1
KILLER=""
stop_workerd() {
  trap '' INT TERM HUP
  kill -"$1" "$WORKERD_PID" 2>/dev/null
  (
    trap '' INT TERM HUP
    sleep 2
    kill -KILL "$WORKERD_PID" 2>/dev/null
  ) &
  KILLER=$!
}
trap 'stop_workerd INT' INT
trap 'stop_workerd TERM' TERM
trap 'stop_workerd TERM' HUP

while :; do
  wait "$WORKERD_PID"
  STATUS=$?
  kill -0 "$WORKERD_PID" 2>/dev/null || break
done
WORKERD_PID=""

if [ -n "$KILLER" ]; then
  kill "$KILLER" 2>/dev/null
  wait "$KILLER" 2>/dev/null
fi
kill "$WATCH_PID" 2>/dev/null
wait "$WATCH_PID" 2>/dev/null

if [ "$STATUS" -ne 0 ] && [ ! -f "$LISTENED" ]; then
  echo "raiden local: workerd exited before serving (status $STATUS). Run pnpm local:dev to use Vite development instead." >&2
fi

exit "$STATUS"
