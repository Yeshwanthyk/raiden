#!/usr/bin/env bash
set -euo pipefail

base=${1:-origin/main}
if ! git rev-parse --verify --quiet "$base^{commit}" >/dev/null; then
  pnpm test:rules
  exec pnpm test
fi

paths=$(mktemp)
trap 'rm -f "$paths"' EXIT
git diff --no-renames --name-only -z "$base" -- >"$paths"
git ls-files --others --exclude-standard -z >>"$paths"

tests=()
ui=false
related=false
rules=false
full=${2:-false}
while IFS= read -r -d '' path; do
  case "$path" in
    tools/oxlint/anti-slop/*) rules=true ;;
    oxlint.config.ts|vitest.config.ts|package.json|pnpm-lock.yaml|.nvmrc|.github/workflows/*|scripts/test-affected.sh) rules=true; full=true ;;
    src/*.test.ts|src/*.test.tsx|cli/*.test.ts|deploy/*.test.ts|eval/*.test.ts|tools/*.test.ts)
      if [[ ! -f "$path" ]]; then
        full=true
        continue
      fi
      tests+=("$path")
      ;;
    src/ui/*.ts|src/ui/*.tsx)
      stem=${path%.*}
      if [[ -f "$path" && ( -f "$stem.test.ts" || -f "$stem.test.tsx" ) ]]; then
        tests+=("$path")
        related=true
      else
        ui=true
      fi
      ;;
    src/ui/*) ui=true ;;
    docs/*.md|README.md) ;;
    *)
      full=true
      ;;
  esac
done <"$paths"

if [[ "$rules" == true ]]; then
  pnpm test:rules
fi

if [[ "$full" == true ]]; then
  pnpm test
elif [[ "$ui" == true ]]; then
  tests+=(src/ui/)
  pnpm exec vitest run "${tests[@]}"
elif [[ "$related" == true ]]; then
  pnpm exec vitest related --run "${tests[@]}"
elif (( ${#tests[@]} )); then
  pnpm exec vitest run "${tests[@]}"
elif [[ "$rules" == false ]]; then
  echo "No affected Vitest suites."
fi
