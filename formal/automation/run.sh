#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
chart="${TLA_CHART:-$root/formal/feed/tla_chart.py}"
out="$root/work/formal-automation"
mkdir -p "$out/negative"

rules=(ScopedReceipts WakeArmed NoBusyStart NoLateStart NoLateConfirm Once NoLostOccurrence Progress)
run() {
  local rule args=()
  for rule in "${rules[@]}"; do args+=(--require-rule "$rule"); done
  python3 "$chart" run Delivery.tla --timeout 60 "${args[@]}" --config "$1"
}

run Delivery.cfg | tee "$out/delivery.log"
grep -q '^  deadlock: holds' "$out/delivery.log"
python3 "$chart" conform delivery.jsonl Delivery.tla --config Delivery.cfg | tee "$out/witness.log"
for pair in Scope:ScopedReceipts ScopedKey:ScopedReceipts Rearm:WakeArmed Recover:WakeArmed \
            BusyGuard:NoBusyStart Fence:NoLateStart Publish:NoLateConfirm Dedup:Once Freeze:NoLostOccurrence; do
  switch=${pair%%:*}
  rule=${pair#*:}
  cfg="$out/negative/$switch.cfg"
  log="$out/negative/$switch.log"
  sed "s/^    $switch = TRUE$/    $switch = FALSE/" Delivery.cfg > "$cfg"
  code=0
  run "$cfg" > "$log" 2>&1 || code=$?
  if [ "$code" -ne 1 ] || ! grep -q "^  $rule: broken" "$log" || grep -q ': not checked' "$log"; then
    cat "$log"
    echo "$switch: expected $rule broken (exit 1) with every rule checked, got exit $code" >&2
    exit 1
  fi
  if [[ "$switch" = Rearm || "$switch" = Recover ]] && ! grep -q '^  Progress: broken' "$log"; then
    cat "$log"
    echo "$switch: expected a stranded occurrence to break Progress" >&2
    exit 1
  fi
  printf '%s off:\n' "$switch"
  grep -E "^  ($rule|Progress): broken" "$log"
done

bash spock.sh Intent
bash spock.sh Authority
bash evidence.sh
bash scheduler.sh
echo "formal/automation: all checks passed; evidence in $out"
