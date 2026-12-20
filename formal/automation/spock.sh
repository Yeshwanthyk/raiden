#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
chart="${TLA_CHART:-$root/formal/feed/tla_chart.py}"
spec=${1:?Choose Intent or Authority}
out="$root/work/formal-automation/$spec"
mkdir -p "$out"
spock="$(python3 "$chart" engine --spock)"
check() {
  local command=$1 model=$2 exit_wanted=$3 outcome=$4 code=0
  local args=()
  if [ "$command" = check ]; then
    args=(--no-config --exact)
  else
    args=(--solver z3 --timeout 10)
  fi
  "$spock" "$command" "$spec.spock" --model "$model" --no-cache --ignore-expect --json "${args[@]}" \
    > "$out/$model.json" || code=$?
  if [ "$code" -ne "$exit_wanted" ]; then
    cat "$out/$model.json"
    echo "$model: expected exit $exit_wanted, got $code" >&2
    exit 1
  fi
  python3 - "$out/$model.json" "$model" "$outcome" <<'PY'
import json, sys
path, model, wanted = sys.argv[1:]
with open(path) as log:
    result = json.loads(log.read().splitlines()[-1])
outcome = result["outcome"]
name = outcome.get("name", outcome["kind"])
if result["model"] != model or result["unchecked"] or name != wanted:
    sys.exit(f"{model}: wanted {wanted}, got {result}")
if wanted == "proved" and not (0 < result["proved"] == result["obligations"]):
    sys.exit(f"{model}: missing proof obligations: {result}")
if wanted.startswith("State::") and (outcome["kind"] != "invariant" or not result["trace"]):
    sys.exit(f"{model}: missing counterexample")
print(result["spec"], model, outcome, result.get("distinct", result.get("proved")))
PY
}

case "$spec" in
  Intent)
    check check fixed 0 ok
    check check card_only 12 State::once
    check check late_write 12 State::once
    check prove safety 0 proved
    ;;
  Authority)
    check check fixed 0 ok
    check check card_only 12 State::once
    check check unreserved 12 State::once
    check check revoked 12 State::granted
    check check replaced 12 State::current
    check check unfenced 12 State::frozen
    check check wrong_dest 12 State::destined
    check check stale_read 12 State::evidenced
    check prove safety 0 proved
    ;;
  *) exit 2 ;;
esac
