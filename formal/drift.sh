#!/usr/bin/env bash
# Names the suites whose cited code changed since someone last compared the two (reviewed.txt).
# drift.sh [suite ...] exits 1 on drift. drift.sh --reviewed <suite> records the code as it is now.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
list="$here/reviewed.txt"
cd "$here/.." || exit 2

known="$(awk '!/^#/ && NF && !seen[$1]++ { print $1 }' "$list")"

check_name() {
  grep -qxF -- "$1" <<< "$known" && return
  echo "Unknown suite: $1. Choose from: ${known//$'\n'/ }" >&2
  exit 2
}

if [ "${1:-}" = --reviewed ]; then
  [ $# -eq 2 ] || { echo "Name the one suite you reviewed: pnpm formal --reviewed <suite>" >&2; exit 2; }
  check_name "$2"
  next="$(mktemp)"
  trap 'rm -f "$next"' EXIT
  while read -r suite hash path; do
    if [ "$suite" = "$2" ]; then
      [ -f "$path" ] || { echo "$path is gone. Fix or remove its $suite line in formal/reviewed.txt first." >&2; exit 1; }
      hash="$(git hash-object "$path")" || exit 1
    fi
    printf '%s\n' "$suite${hash:+ $hash}${path:+ $path}"
  done < "$list" > "$next"
  cat "$next" > "$list"
  echo "Recorded the code $2 describes in formal/reviewed.txt."
  exit
fi

for name in "$@"; do check_name "$name"; done
[ $# -gt 0 ] || set -- $known

drift=0
for name in "$@"; do
  changes=""
  while read -r suite hash path; do
    [ "$suite" = "$name" ] || continue
    if [ ! -f "$path" ]; then
      changes+="  $path is gone (deleted or renamed), fix its line in formal/reviewed.txt"$'\n'
    elif [ "$hash" = - ]; then
      changes+="  $path was never compared with the model"$'\n'
    elif [ "$(git hash-object "$path")" != "$hash" ]; then
      changes+="  $path changed, see: git diff ${hash:0:12} $path"$'\n'
    fi
  done < "$list"
  [ -n "$changes" ] || continue
  drift=1
  printf 'formal/%s may no longer match the code it describes:\n%s' "$name" "$changes"
  case "${REPLAYED:-} $name" in
    "1 root" | "1 feed" | "1 automation") echo "  Its replay of the real code passed, so the risk is lower." ;;
  esac
  echo "  Compare them, fix the model if needed, then run: pnpm formal --reviewed $name"
done
exit "$drift"
