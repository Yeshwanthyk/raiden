#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
out="$root/work/formal"
mkdir -p "$out"
cd "$here"
python3 feed/tla_chart.py run Sync.tla --config SyncBefore.cfg --fix Sync.cfg --chart tool --viz chart.viz -o "$out/chart.checked.viz"
python3 feed/tla_chart.py run Recovery.tla --config RecoveryBefore.cfg --fix Recovery.cfg --chart wake --viz recovery.viz -o "$out/recovery.checked.viz"
python3 feed/tla_chart.py run Memory.tla --config MemoryEdit.cfg --fix Memory.cfg --chart phase --viz memory.viz -o "$out/memory.checked.viz"
for before in SyncChain SyncAbort RecoveryWhole RecoveryEarly; do
  code=0
  python3 feed/tla_chart.py run "${before%?????}.tla" --config "$before.cfg" > "$out/$before.txt" || code=$?
  if [ "$code" -ne 1 ]; then
    cat "$out/$before.txt"
    echo "$before.cfg: expected a broken rule (exit 1), got exit $code"
    exit 1
  fi
  sed -n '1,2p' "$out/$before.txt"
done
for before in MemoryStale MemoryFork MemoryCache; do
  code=0
  python3 feed/tla_chart.py run Memory.tla --config "$before.cfg" > "$out/$before.txt" || code=$?
  if [ "$code" -ne 1 ]; then
    cat "$out/$before.txt"
    echo "$before.cfg: expected a broken rule (exit 1), got exit $code"
    exit 1
  fi
  sed -n '1,2p' "$out/$before.txt"
done
python3 feed/tla_chart.py types Sync.tla | python3 -c 'import sys; print("\n".join(l if not l.startswith("export type") else "\n" + l for l in sys.stdin.read().splitlines() if not l.startswith(("//", "/**"))))' > "$out/sync.types.ts"
diff -u "$root/src/session/sync.types.ts" "$out/sync.types.ts"
python3 feed/tla_chart.py types Memory.tla | python3 -c 'import sys; print("\n".join(l if not l.startswith("export type") else "\n" + l for l in sys.stdin.read().splitlines() if not l.startswith(("//", "/**"))))' > "$out/memory.types.ts"
diff -u "$root/src/session/memory/memory.types.ts" "$out/memory.types.ts"
node --experimental-strip-types --no-warnings conform.ts > "$out/sync.jsonl"
python3 feed/tla_chart.py conform "$out/sync.jsonl" Sync.tla
node --experimental-strip-types --no-warnings memory-conform.ts > "$out/memory.jsonl"
python3 feed/tla_chart.py conform "$out/memory.jsonl" Memory.tla
mutant() {
  local name="$1" from="$2" to="$3" count="$4"
  local dir="$out/mutant-$name"
  rm -rf "$dir"
  mkdir -p "$dir/formal"
  cp -R "$root/src" "$dir/"
  cp conform.ts "$dir/formal/"
  python3 - "$dir/src/session/exec.ts" "$from" "$to" "$count" <<'PY'
import sys, re
path, old, new, count = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
text = open(path).read()
changed, matches = re.subn(old, lambda _: new, text)
assert matches == count, f"{old!r} found {matches} times, expected {count}; update the mutant"
open(path, "w").write(changed)
PY
  node --experimental-strip-types --no-warnings "$dir/formal/conform.ts" > "$dir/trace.jsonl"
  local code=0
  python3 feed/tla_chart.py conform "$dir/trace.jsonl" Sync.tla > "$dir/conform.txt" || code=$?
  if [ "$code" -ne 20 ]; then
    cat "$dir/conform.txt"
    echo "conform without $name: expected a rejected trace (exit 20), got exit $code"
    exit 1
  fi
  echo "conform without $name: rejected (exit 20), as it must be"
}
mutant finalize 'await finalize\(exec(?:, record)?\)' 'Option.some("pulled" as const)' 2
mutant chain 'const chain = serial\(\);' 'const chain = async <A>(work: () => Promise<A>) => work();' 1
