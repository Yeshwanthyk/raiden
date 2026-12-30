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

"$root/node_modules/.bin/tsc" -p .
traces=$(mktemp -d "$out/traces.XXXXXXXX")
conform() { python3 "$chart" conform "$1" Delivery.tla --config Delivery.cfg; }
node --experimental-strip-types --no-warnings conform.ts "$traces"
for name in normal lost busy restart timeout stopped deleted deleted-late; do
  printf '%s ' "$name"
  conform "$traces/$name.jsonl"
done
mutant() {
  local name=$1 scenario=$2 from=$3 to=$4 symptom=$5 dir="$out/mutant-$1" code=0
  rm -rf "$dir"
  mkdir -p "$dir/formal/feed" "$dir/formal/automation"
  cp -R "$root/src" "$dir/"
  cp ../feed/hook.mjs ../feed/storage.mjs "$dir/formal/feed/"
  cp conform.ts "$dir/formal/automation/"
  python3 - "$dir/src/home/follow-ups.ts" "$from" "$to" <<'PY'
import sys
path, old, new = sys.argv[1:]
text = open(path).read()
assert text.count(old) == 1, f"{old!r} found {text.count(old)} times, expected 1; update the mutant"
open(path, "w").write(text.replace(old, new))
PY
  node --experimental-strip-types --no-warnings "$dir/formal/automation/conform.ts" "$dir" "$scenario"
  conform "$dir/$scenario.jsonl" > "$dir/conform.txt" || code=$?
  if [ "$code" -ne 20 ] || ! grep -qF "$symptom" "$dir/$scenario.jsonl"; then
    cat "$dir/conform.txt"
    echo "conform with $name: expected $symptom in a rejected trace (exit 20), got exit $code" >&2
    exit 1
  fi
  echo "conform with $name: rejected (exit 20), as it must be"
}
mutant forgotten-ack lost 'handled=? WHERE rule=? AND seq<=?' 'handled=? WHERE rule=? AND seq<?' \
  '"action":"Confirm","state":{"ledger":["pending"'
mutant second-delivery lost 'sql.exec("UPDATE follow_state SET run=NULL,retry=?' \
  'decisions.clear(id, operation); sql.exec("UPDATE follow_state SET run=NULL,operation=NULL,through_seq=NULL,retry=?' \
  '"starts":[2,'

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
