#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
out=work/automation/hegel
mkdir -p "$out"
if [[ ! -f "$out/node_modules/@hegeldev/hegel/package.json" ]]; then
  npm install --prefix "$out" --no-audit --no-fund --prefer-offline --fetch-retries=0 --fetch-timeout=10000 --save-exact @hegeldev/hegel@0.6.7
fi
cp verification/automation/delivery.mjs "$out/"
cd "$out"
exec node --experimental-strip-types --no-warnings delivery.mjs "$root"
