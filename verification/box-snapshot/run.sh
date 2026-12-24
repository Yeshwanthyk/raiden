#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
out=work/box-snapshot/tools
mkdir -p "$out"
if [[ ! -x "$out/node_modules/.bin/esbuild" ]]; then
  npm install --prefix "$out" --no-audit --no-fund --save-exact esbuild@0.28.2
fi
"$out/node_modules/.bin/esbuild" verification/box-snapshot/parent.ts \
  --bundle --platform=browser --format=esm --target=es2022 \
  --outfile="$out/parent.js"
node --experimental-strip-types --no-warnings verification/box-snapshot/verify.mjs "$out/parent.js" "$root"
