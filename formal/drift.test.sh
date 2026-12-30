#!/usr/bin/env bash
# Checks drift.sh in a temporary copy: change a cited file, delete one, record again.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
mkdir -p "$dir/formal" "$dir/src"
cp "$here/run.sh" "$here/drift.sh" "$dir/formal/"
cd "$dir" || exit 2
bad=0

# expect <name> <exit> <text the output must hold, or empty for no output> <command ...>
expect() {
  local name=$1 want=$2 text=$3 out code=0
  shift 3
  out="$("$@" 2>&1)" || code=$?
  if [ "$code" -ne "$want" ] || [[ "$out" != *"$text"* ]] || { [ -z "$text" ] && [ -n "$out" ]; }; then
    printf 'drift: %s: expected exit %s and "%s", got exit %s\n%s\n' "$name" "$want" "$text" "$code" "$out"
    bad=1
  fi
}
drift() { bash formal/drift.sh "$@"; }
record() { bash formal/run.sh --reviewed "$@"; }

echo one > src/a.ts
echo two > src/b.ts
printf '%s\n' '# note' 'root - src/a.ts' 'root - src/b.ts' 'box - src/b.ts' > formal/reviewed.txt

expect "never compared" 1 "src/a.ts was never compared" drift root
expect "record root" 0 "Recorded" record root
expect "root is clean" 0 "" drift root
expect "box is still unrecorded" 1 "formal/box may" drift
expect "record box" 0 "Recorded" record box
expect "all clean" 0 "" drift

echo changed >> src/a.ts
expect "changed file" 1 "src/a.ts changed" drift
expect "says what to do" 1 "pnpm formal --reviewed root" drift
expect "only root cites it" 0 "" drift box
expect "replay passed" 1 "the risk is lower" env REPLAYED=1 bash formal/drift.sh root
expect "record the change" 0 "Recorded" record root
expect "clean again" 0 "" drift

before="$(cat formal/reviewed.txt)"
rm src/b.ts
expect "deleted file, first suite" 1 "formal/root may" drift
expect "deleted file, second suite" 1 "src/b.ts is gone" drift box
expect "cannot record a deleted file" 1 "src/b.ts is gone" record box
expect "no suite named" 2 "Name the one suite" record
expect "two suites named" 2 "Name the one suite" record root box
expect "unknown suite" 2 "Unknown suite: nope" record nope
[ "$before" = "$(cat formal/reviewed.txt)" ] || { echo "drift: a refused record changed reviewed.txt"; bad=1; }
[ "$(head -n 1 formal/reviewed.txt)" = "# note" ] || { echo "drift: recording lost a comment"; bad=1; }

suites="$(sed -n 's/^all=(\(.*\))$/\1/p' "$here/run.sh" | tr ' ' '\n' | sort)"
listed="$(awk '!/^#/ && NF { print $1 }' "$here/reviewed.txt" | sort -u)"
[ "$suites" = "$listed" ] || { echo "drift: reviewed.txt and run.sh name different suites"; bad=1; }

[ "$bad" -eq 0 ] && echo "drift: ok"
exit "$bad"
