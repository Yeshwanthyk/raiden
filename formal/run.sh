#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
out="$root/work/formal"
mkdir -p "$out"
cd "$here"
python3 tla_chart.py run Sync.tla --config SyncBefore.cfg --fix Sync.cfg --chart tool --viz chart.viz -o "$out/chart.checked.viz"
python3 tla_chart.py types Sync.tla | python3 -c 'import sys; print("\n".join(l if not l.startswith("export type") else "\n" + l for l in sys.stdin.read().splitlines() if not l.startswith(("//", "/**"))))' > "$out/sync.types.ts"
diff -u "$root/src/session/sync.types.ts" "$out/sync.types.ts"
node --experimental-strip-types --no-warnings conform.ts > "$out/sync.jsonl"
python3 tla_chart.py conform "$out/sync.jsonl" Sync.tla
