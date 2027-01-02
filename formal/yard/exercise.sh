#!/usr/bin/env bash
# Replays each counterexample of the Yard model on a real Linux machine with systemd.
# exercise.sh <ssh host>, about a minute. It works in its own cache folder and removes it.
set -euo pipefail
host="${1:?exercise.sh <ssh host>}"
here="$(cd "$(dirname "$0")" && pwd)"
replay() {
  local script failed=0 id root runs writers=() n
  script=$(cat)
  root=$(mktemp -d ~/.cache/raiden-replay.XXXXXX)
  export XDG_CACHE_HOME=$root
  runs=$root/raiden-box/runs
  mkdir -p "$runs" "$root/bin"
  yard() { bash -c "$script" yard "$@"; }
  says() { if "${@:2}"; then echo "ok   $1"; else echo "FAIL $1"; failed=1; fi; }
  present() { [ -e "$runs/$id" ]; }
  absent() { [ ! -e "$runs/$id" ]; }
  mute() { XDG_RUNTIME_DIR=/nowhere DBUS_SESSION_BUS_ADDRESS=unix:path=/nowhere yard "$@" > /dev/null 2>&1; }
  unsure() { local code=0; mute left "$id" || code=$?; [ "$code" = 3 ]; }

  id=$(openssl rand -hex 4)
  mkdir "$runs/$id"
  touch -d '5 min ago' "$runs/$id"
  systemd-run --user --quiet --unit "raiden-box-$id" sleep 60
  says "Told: no claim when systemd is silent" unsure
  mute sweep || true
  says "Spared: a sweep that cannot ask deletes nothing" present
  yard sweep 2> /dev/null
  says "Spared: a sweep keeps a live run" present
  systemctl --user stop "raiden-box-$id"
  yard sweep 2> /dev/null
  says "a sweep removes a run that ended" absent

  id=$(openssl rand -hex 4)
  printf '#!/bin/bash\nkill -9 $$\n' > "$root/bin/systemd-run"
  chmod +x "$root/bin/systemd-run"
  (PATH="$root/bin:$PATH" yard up "$id" 5999 < /dev/null) > /dev/null 2>&1 || true
  says "Owned: dying before the unit starts leaves no folder" absent

  id=$(openssl rand -hex 4)
  mkfifo "$root/in"
  (yard up "$id" 5999 < "$root/in") > /dev/null 2>&1 &
  exec 9> "$root/in"
  for n in $(seq 50); do [ ! -e "$runs/$id/yard.sh" ] || break; sleep 0.1; done
  says "a run makes its folder" present
  if present; then
    for n in $(seq 16); do
      (mkdir "$runs/$id/$n" && cd "$runs/$id/$n" && seq 120000 | xargs touch) &
      writers+=($!)
    done
    wait "${writers[@]}"
  fi
  exec 9>&-
  for n in $(seq 600); do
    [ "$(systemctl --user show -P ActiveState "raiden-box-$id")" != inactive ] || break
    sleep 0.2
  done
  says "Owned: 1.9 million files are removed in full" absent
  rm -rf "${root:?}"
  return "$failed"
}
ssh "$host" "bash -c $(printf %q "$(declare -f replay); set -euo pipefail; replay")" < "$here/../../tools/sandbox/yard.sh"
