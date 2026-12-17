#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=work/feed/tools
mkdir -p "$out/corpus"
npm install --prefix "$out" --no-audit --no-fund --save-exact @hegeldev/hegel@0.6.7 @jazzer.js/core@4.0.0 esbuild@0.28.2
"$out/node_modules/.bin/esbuild" src/home/feed.ts --bundle --packages=external --platform=node --format=cjs --outfile="$out/feed-boundary.cjs"
cp verification/feed/*js "$out/"
cd "$out"
node_modules/.bin/esbuild fuzz.mjs --bundle --platform=node --format=cjs --packages=external --external:./feed-boundary.cjs --outfile=fuzz.cjs
node --experimental-strip-types --no-warnings access.mjs "$(cd ../../.. && pwd)"
node property.mjs
for action in apply done restore later save noise useful dismiss; do
 printf '{"id":"card","action":"%s","version":1,"draft":"edited","args":"{}"}' "$action" >"corpus/$action"
done
node -e 'require("node:fs").writeFileSync("corpus/deep",JSON.stringify({id:"card",action:"save",version:1,draft:"x",args:"{\"x\":"+"[".repeat(3000)+"0"+"]".repeat(3000)+"}"}))'
node_modules/.bin/jazzer fuzz.cjs corpus -i feed-boundary -- -runs="${RUNS:-5000}" -seed=48397 -max_len=18000 -timeout=10
