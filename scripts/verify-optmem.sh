#!/usr/bin/env bash
set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root"
pin=1fb164cf39028047781f72ac3bb1e5a691c1dcb0
memo="$root/memo"
curl -fsS --max-time 30 "https://raw.githubusercontent.com/VictorTaelin/OptMem/$pin/memo" -o "$memo"
echo "3dc120d01be3115ef6267eab4103e7909fc830d6227b549f20991ba999ee9ffb  $memo" | sha256sum -c -
for scope in personal project-a project-b; do
  MEMORY_DIR="$root/$scope" python3 -I "$memo" init >/dev/null
done
export MEMORY_DIR="$root/personal"
python3 -I "$memo" note 'Synthetic: Prefer small commits.'
python3 -I "$memo" note 'Synthetic: Use pnpm.'
python3 -I "$memo" nap 0-1 'Synthetic: Small commits, pnpm.'
MEMORY_DIR="$root/project-a" python3 -I "$memo" note 'Synthetic: project A only'
python3 -I "$memo" wake | grep -F 'Prefer small commits.'
python3 -I "$memo" zoom 0-1 | grep -F 'Use pnpm.'
python3 -I "$memo" recall 'project A' | grep -Fx 'No match.'
MEMORY_DIR="$root/project-b" python3 -I "$memo" recall 'project A' | grep -Fx 'No match.'
MEMORY_DIR="$root/project-a" python3 -I "$memo" recall 'project A' | grep -F 'project A only'
python3 -I "$memo" forget 0-1
python3 -I "$memo" recall pnpm | grep -F 'Use pnpm.'
python3 -I "$memo" nap | grep -F 'Compress memories #0-1'
if [[ ${1:-} == --sessions ]]; then
  server=$(node --input-type=module -e 'import {MEMO_SERVER} from "./src/home/memo.ts"; process.stdout.write(MEMO_SERVER.replace("0.0.0.0", "127.0.0.1"))')
  python3 -I -c "$server" &
  pid=$!
  trap 'kill "$pid" || true; rm -rf "$root"' EXIT
  curl --retry 5 --retry-connrefused -fsS http://127.0.0.1:8789/health
  kill -0 "$pid"
  RAIDEN_OPTMEM_TEST="$memo" node_modules/.bin/vitest run --project contract src/session/session.test.ts -t OptMem
fi
