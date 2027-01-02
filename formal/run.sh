#!/usr/bin/env bash
# Runs every formal suite, or only the ones named: pnpm formal [suite ...]
# Records that you compared a suite with the code it describes: pnpm formal --reviewed <suite>
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
logs="$root/work/formal/logs"
chart="$here/feed/tla_chart.py"
all=(feed automation root box checkout crew desk handoff optmem yard)

suite() {
  local name=$1 script="$here/$1/run.sh" needs="python3 everystate spock" missing="" tool code=0
  case $name in
    root) script="$here/root.sh" needs="python3 everystate node node_modules" ;;
    feed) needs="$needs node pnpm node_modules" ;;
    automation) needs="$needs node node_modules" ;;
  esac
  for tool in $needs; do
    case $tool in
      everystate) [ -n "${EVERYSTATE:-}" ] ;;
      spock) [ -n "${SPOCK:-}" ] ;;
      node_modules) [ -d "$root/node_modules" ] ;;
      *) command -v "$tool" > /dev/null ;;
    esac || missing="$missing $tool"
  done
  if [ -n "$missing" ]; then
    printf 'fail     %-11s could not run, missing:%s\n' "$name" "$missing"
    return 1
  fi
  SECONDS=0
  bash "$script" > "$logs/$name.log" 2>&1 || code=$?
  if [ "$code" -eq 0 ]; then
    printf 'pass     %-11s %4ss\n' "$name" "$SECONDS"
  else
    printf 'fail     %-11s %4ss  exit %s, work/formal/logs/%s.log ends:\n%s\n' \
      "$name" "$SECONDS" "$code" "$name" "$(tail -n 15 "$logs/$name.log" | sed 's/^/  | /')"
    return 1
  fi
}

if [ "${1:-}" = --suite ]; then
  suite "$2"
  exit
fi
[ "${1:-}" != --reviewed ] || exec bash "$here/drift.sh" "$@"

for name in "$@"; do
  case " ${all[*]} " in
    *" $name "*) ;;
    *) echo "Unknown suite: $name. Choose from: ${all[*]}" >&2; exit 2 ;;
  esac
done
mkdir -p "$logs"

# Resolve the engines once, so suites running together never build or download them at the same time.
EVERYSTATE="$(python3 "$chart" engine)" || EVERYSTATE=""
SPOCK="$(python3 "$chart" engine --spock)" || SPOCK=""
export EVERYSTATE SPOCK TLA_CHART="$chart" SPOCK_WORKERS="${SPOCK_WORKERS:-2}"

failed=0
if [ $# -eq 0 ]; then
  set -- "${all[@]}"
  bash "$here/drift.test.sh" || failed=1
  echo "skipped  handoff/exercise.sh, yard/exercise.sh and optmem/run.sh --sessions use the network, run them directly"
fi
# No two suites write to the same place under work/. EveryState uses one thread per suite.
printf '%s\n' "$@" | xargs -P 3 -n 1 bash "$here/run.sh" --suite || failed=1
[ "$failed" -eq 0 ] || echo "Some formal suites failed."
REPLAYED=$((1 - failed)) bash "$here/drift.sh" "$@" || failed=1
exit "$failed"
