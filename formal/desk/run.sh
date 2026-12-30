#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
chart="${TLA_CHART:-$PWD/../feed/tla_chart.py}"
out=../../work/formal/desk
mkdir -p "$out"
python3 "$chart" run Desk.tla --config Before.cfg --fix Desk.cfg --require-rule OnlyCurrent --viz chart.viz -o "$out/chart.checked.viz" | tee "$out/check.log"
grep -q 'OnlyCurrent: broken' "$out/check.log"
spock="$(python3 "$chart" engine --spock)"
"$spock" check Desk.spock
