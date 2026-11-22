#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
out="$root/work/formal"
mkdir -p "$out"
cd "$here"
python3 tla_chart.py run Sync.tla --config SyncBefore.cfg --fix Sync.cfg --chart tool --viz chart.viz -o "$out/chart.checked.viz"
for before in SyncChain SyncAbort; do
  code=0
  python3 tla_chart.py run Sync.tla --config "$before.cfg" > "$out/$before.txt" || code=$?
  if [ "$code" -ne 1 ]; then
    cat "$out/$before.txt"
    echo "$before.cfg: expected a broken rule (exit 1), got exit $code"
    exit 1
  fi
  sed -n '1,2p' "$out/$before.txt"
done
python3 tla_chart.py types Sync.tla | python3 -c 'import sys; print("\n".join(l if not l.startswith("export type") else "\n" + l for l in sys.stdin.read().splitlines() if not l.startswith(("//", "/**"))))' > "$out/sync.types.ts"
diff -u "$root/src/session/sync.types.ts" "$out/sync.types.ts"
node --experimental-strip-types --no-warnings conform.ts > "$out/sync.jsonl"
python3 tla_chart.py conform "$out/sync.jsonl" Sync.tla
mutant="$out/mutant"
rm -rf "$mutant"
mkdir -p "$mutant/formal" "$mutant/src"
cp -R "$root/src/session" "$mutant/src/"
cp conform.ts "$mutant/formal/"
python3 - "$mutant/src/session/exec.ts" <<'PY'
import sys
path = sys.argv[1]
text = open(path).read()
cut = text.replace("await finalize(exec)", 'Option.some("pulled" as const)')
assert cut.count('Option.some("pulled" as const)') == 2, "finalize calls moved; update the mutant"
open(path, "w").write(cut)
PY
node --experimental-strip-types --no-warnings "$mutant/formal/conform.ts" > "$out/mutant.jsonl"
code=0
python3 tla_chart.py conform "$out/mutant.jsonl" Sync.tla > "$out/mutant.txt" || code=$?
if [ "$code" -ne 20 ]; then
  cat "$out/mutant.txt"
  echo "conform without finalize: expected a rejected trace (exit 20), got exit $code"
  exit 1
fi
echo "conform without finalize: rejected (exit 20), as it must be"
