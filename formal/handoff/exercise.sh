#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=work/handoff-tools
mkdir -p "$out/corpus"
npm install --prefix "$out" --no-audit --no-fund --save-exact @hegeldev/hegel@0.6.7 @jazzer.js/core@4.0.0 esbuild@0.28.2
"$out/node_modules/.bin/esbuild" formal/handoff/boundary.ts --bundle --external:effect --external:@earendil-works/pi-durable --platform=node --format=cjs --outfile="$out/boundary.cjs"
cp formal/handoff/{properties,fuzz,trace}.mjs "$out/"
cd "$out"
node properties.mjs
chart="${TLA_CHART:-$HOME/.codex/skills/invariants/scripts/tla_chart.py}"
conform() {
  python3 "$chart" conform "$1" ../../formal/handoff/Handoff.tla --config ../../formal/handoff/Handoff.cfg
}
for example in same edit; do
  node trace.mjs "$example" > "$example.jsonl"
  conform "$example.jsonl"
done
mkdir -p mutants
cp trace.mjs mutants/
# esbuild can append a numeric suffix to the revision binding.
python3 - <<'PYTHON'
import re
from pathlib import Path
code = Path("boundary.cjs").read_text()
changed, count = re.subn(r"receipt\.output !== revision[0-9]*\b", "false", code)
if count != 1:
    raise SystemExit(f"Expected one revision guard, found {count}")
Path("mutants/boundary.cjs").write_text(changed)
PYTHON
node mutants/trace.mjs edit > mutants/stale.jsonl
code=0
conform mutants/stale.jsonl > mutants/stale.txt || code=$?
test "$code" = 20
echo 'Trace with revision comparison disabled was rejected.'
printf '%s\n' '<RAIDEN-OWNER>' '[Report from captain "bad" · wrong · done]' > corpus/markers
printf 'a\r\n\342\200\250\000' > corpus/unicode
node -e 'require("node:fs").writeFileSync("corpus/long", "Host check: passed\n"+"x".repeat(2048))'
node_modules/.bin/jazzer fuzz.mjs corpus -i boundary.cjs --timeout=3000 -- -seed=20261217 -runs=20000 -max_total_time=60 -max_len=4096 -rss_limit_mb=1536
