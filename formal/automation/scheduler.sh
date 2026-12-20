#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
chart="${TLA_CHART:-$root/formal/feed/tla_chart.py}"
out="$root/work/formal-scheduler"
mkdir -p "$out/negative"

rules=(AlarmExact TargetExclusive LeaseFresh SnoozeHeld NoReminderCharge Progress)
run() {
  local rule args=()
  for rule in "${rules[@]}"; do args+=(--require-rule "$rule"); done
  python3 "$chart" run Scheduler.tla --timeout 60 "${args[@]}" --config "$1"
}

run Scheduler.cfg | tee "$out/scheduler.log"
grep -q '^  deadlock: holds' "$out/scheduler.log"
for pair in Recover:AlarmExact Rearm:AlarmExact Independent:LeaseFresh \
            SnoozeArm:AlarmExact SnoozeHold:SnoozeHeld BusyLock:TargetExclusive \
            ReminderFree:NoReminderCharge Refill:Progress; do
  switch=${pair%%:*}
  rule=${pair#*:}
  cfg="$out/negative/$switch.cfg"
  log="$out/negative/$switch.log"
  sed "s/^    $switch = TRUE$/    $switch = FALSE/" Scheduler.cfg > "$cfg"
  code=0
  run "$cfg" > "$log" 2>&1 || code=$?
  if [ "$code" -ne 1 ] || ! grep -q "^  $rule: broken" "$log" || grep -q ': not checked' "$log"; then
    cat "$log"
    echo "$switch: expected $rule broken (exit 1) with every rule checked, got exit $code" >&2
    exit 1
  fi
  if [[ "$switch" = Recover || "$switch" = SnoozeArm || "$switch" = Refill ]] \
     && ! grep -q '^  Progress: broken' "$log"; then
    cat "$log"
    echo "$switch: expected Progress broken" >&2
    exit 1
  fi
  printf '%s off:\n' "$switch"
  grep -E "^  ($rule|Progress): broken" "$log"
done
echo "formal/automation/Scheduler: all checks passed; evidence in $out"
