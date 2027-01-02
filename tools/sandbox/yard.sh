#!/usr/bin/env bash
# The Linux side of the local box. One run is one systemd unit and one folder.
# Inside the unit, raiden and a private rootless Docker share their own network
# and process namespaces. raiden's state is on a tmpfs only they can see, so
# logins and keys go when the last process does, however it ends.
set -euo pipefail

LEASE=60
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/raiden-box"
RUNS="$CACHE/runs"

named() {
  [[ "$1" =~ ^[a-z0-9]{8}$ ]] || { echo "not a run: $1" >&2; exit 2; }
}

mapped() {
  unshare --user --map-auto --map-root-user "$@"
}

# Fails when systemd gives no answer, so nobody takes silence for "not running".
live() {
  local state
  state=$(systemctl --user show -P ActiveState "raiden-box-$1") || { echo "systemd does not answer" >&2; exit 1; }
  [ "$state" != inactive ] && [ "$state" != failed ]
}

drop() {
  named "$1"
  systemctl --user stop "raiden-box-$1" 2>/dev/null || true
  systemctl --user reset-failed "raiden-box-$1" 2>/dev/null || true
  mapped rm -rf "${RUNS:?}/$1"
}

sweep() {
  local folder id
  for folder in "$RUNS"/*/; do
    [ -d "$folder" ] || continue
    id=$(basename "$folder")
    live "$id" && continue
    echo "Removing what run $id left behind" >&2
    drop "$id"
  done
  # A run killed while saving an image layer leaves a half-written copy.
  [ ! -d "$CACHE/images" ] || find "$CACHE/images" -type f -name '*.*-*-*-*-*' -mmin +10 -delete
}

left() {
  local found=0 id units which="${1:-}"
  units=$(systemctl --user list-units --all --plain --no-legend "raiden-box-$which*") ||
    { echo "systemd does not answer" >&2; return 3; }
  if [ -z "$which" ] && [ -e "$CACHE" ]; then echo "folder $CACHE"; found=1; fi
  for id in "$RUNS/$which"*; do [ -e "$id" ] && { echo "folder $id"; found=1; }; done
  while read -r id _; do [ -n "$id" ] && { echo "unit $id"; found=1; }; done \
    <<< "$units"
  while read -r id; do [ -n "$id" ] && { echo "process $id"; found=1; }; done \
    < <(pgrep -u "$(id -u)" -af "$RUNS/$which" | grep -v "yard.sh left" || true)
  return "$found"
}

clean() {
  local unit
  for unit in $(systemctl --user list-units --all --plain --no-legend 'raiden-box-*' | awk '{print $1}'); do
    systemctl --user stop "$unit" || true
  done
  [ ! -e "$CACHE" ] || mapped rm -rf "${CACHE:?}"
}

prepare() {
  named "$1"
  local tool
  for tool in dockerd pasta nft newuidmap systemd-run unshare node npx; do
    command -v "$tool" >/dev/null || { echo "$(hostname) needs $tool" >&2; exit 1; }
  done
  sweep
  mkdir -p "$CACHE"
  chmod 700 "$CACHE"
  mkdir -p "$RUNS" "$CACHE"/{images,pnpm,npm,data}
  echo "$RUNS/$1"
}

up() {
  named "$1"
  exec systemd-run --user --unit "raiden-box-$1" --pipe --wait --collect --quiet --expand-environment=no \
    -p Delegate=yes -p KillMode=control-group -p KillSignal=SIGKILL -p TimeoutStopSec=infinity \
    -p MemoryMax=16G -p MemorySwapMax=0 -p CPUWeight=50 \
    -p "ExecStopPost=$(command -v unshare) --user --map-auto --map-root-user rm -rf $RUNS/$1" \
    -E "PATH=$PATH" -E "XDG_CACHE_HOME=$(dirname "$CACHE")" \
    bash -c "$BASH_EXECUTION_STRING" yard hold "$@"
}

reachable() {
  local port address
  for address in $(ip -4 route show default | awk '{print $3}') \
    $(ip -4 -o addr show scope global | awk '{sub("/.*", "", $4); print $4}'); do
    for port in 22 53 80 443; do
      timeout 1 bash -c "echo > /dev/tcp/$address/$port" 2>/dev/null && echo "$address:$port"
    done
  done
  return 0
}

hold() {
  local run="$RUNS/$1" group yard child="" status=0 node size
  # Only the unit makes the folder, so there is never one that nothing will remove.
  mkdir -m 700 "$run" "$run/checkout"
  echo "$BASH_EXECUTION_STRING" > "$run/yard.sh"
  read -r -t "$LEASE" size
  timeout "$LEASE" head -c "$size" | tar -x -C "$run/checkout"
  group="/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)"
  node=$(node -p 'require("path").resolve(process.execPath, "../..")')
  mkdir "$group/hold" "$group/yard"
  echo $$ > "$group/hold/cgroup.procs"
  echo "+cpu +memory +pids" > "$group/cgroup.subtree_control"
  if [ "${3:-}" = check ]; then reachable | sort -u > "$run/reachable"; fi
  unshare --user --map-auto --map-root-user --net --mount --pid --ipc --uts --fork --kill-child \
    bash "$run/yard.sh" enter "$group/yard" "$1" "$2" "$node" "${3:-}" </dev/null &
  yard=$!
  until child=$(pgrep -P "$yard"); do kill -0 "$yard"; sleep 0.05; done
  pasta --config-net -4 -I up0 -a 192.0.2.2 -n 24 -g 192.0.2.1 --no-map-gw \
    -t none -u none -T none -U none -q -f "$child" 2>"$run/network.log" </dev/null &
  while kill -0 "$yard" 2>/dev/null; do
    IFS= read -r -t "$LEASE" _ || exit 0
  done
  wait "$yard" || status=$?
  exit "$status"
}

enter() {
  echo 0 > "$1/cgroup.procs"
  shift
  exec unshare --cgroup bash "$RUNS/$1/yard.sh" inside "$@"
}

inside() {
  local run="$RUNS/$1" port="$2" node="$3" mode="$4" folder
  mount --make-rprivate /
  mount -t tmpfs -o mode=700 tmpfs /mnt
  for folder in "$run" "$CACHE"/{images,pnpm,npm,data} "$node"; do
    mkdir -p "/mnt$folder"
    mount --bind "$folder" "/mnt$folder"
  done
  mount -t tmpfs -o mode=700 tmpfs "$HOME"
  for folder in "$run" "$CACHE"/{images,pnpm,npm,data} "$node"; do
    mkdir -p "$folder"
    mount --bind "/mnt$folder" "$folder"
  done
  umount -l /mnt
  mount -t tmpfs tmpfs /run
  mount -t tmpfs tmpfs /tmp
  mount -t proc proc /proc
  mount -t cgroup2 cgroup2 /sys/fs/cgroup
  mkdir /sys/fs/cgroup/raiden
  echo 0 > /sys/fs/cgroup/raiden/cgroup.procs
  echo "+cpu +memory +pids" > /sys/fs/cgroup/cgroup.subtree_control
  folder=$(readlink -m /etc/resolv.conf)
  mkdir -p "$(dirname "$folder")"
  echo "nameserver 1.1.1.1" > /run/nameserver
  if [[ "$folder" == /run/* ]]; then cp /run/nameserver "$folder"; else mount --bind /run/nameserver "$folder"; fi

  ip link set lo up
  nft -f - <<'RULES'
table inet wall {
  set private {
    type ipv4_addr
    flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12,
                 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3 }
  }
  chain away {
    type filter hook postrouting priority -300; policy accept;
    oifname "lo" accept
    oifname "up0" ip daddr @private drop
    oifname "up0" meta nfproto ipv6 drop
  }
}
RULES
  until ip route | grep -q default; do sleep 0.05; done

  mkdir -p /run/home /run/state
  cd "$run/checkout"
  exec env -i PATH="$node/bin:/usr/local/bin:/usr/bin:/bin" HOME=/run/home LANG=C.UTF-8 CI=1 \
    XDG_DATA_HOME="$CACHE/data" npm_config_cache="$CACHE/npm" pnpm_config_store_dir="$CACHE/pnpm" \
    RAIDEN_IMAGE_CACHE="$CACHE/images" DOCKER_HOST=unix:///run/docker.sock \
    bash "$run/yard.sh" work "$run" "$port" "$mode"
}

work() {
  local run="$1" port="$2" mode="$3" docker installed
  # Containers inherit the machine's src_valid_mark. Tailscale and WireGuard
  # turn it on, and then the kernel drops what workerd's network helper marks.
  cat > /run/runtime <<'RUNTIME'
#!/usr/bin/env bash
bundle=""
for ((i = 1; i < $#; i++)); do
  if [ "${!i}" = --bundle ]; then i=$((i + 1)); bundle="${!i}"; fi
done
[ -z "$bundle" ] || sed -i 's/"sysctl":{/&"net.ipv4.conf.all.src_valid_mark":"0",/' "$bundle/config.json"
exec runc "$@"
RUNTIME
  chmod +x /run/runtime
  dockerd --add-runtime raiden=/run/runtime --default-runtime raiden --data-root "$run/docker" --exec-root /run/docker --pidfile /run/docker.pid \
    -H "$DOCKER_HOST" --config-file /dev/null --dns 1.1.1.1 --bip 192.168.213.1/24 \
    > "$run/docker.log" 2>&1 &
  docker=$!
  npx --yes "pnpm@$(node -p 'require("./package.json").packageManager.split("@")[1].split("+")[0]')" \
    install --frozen-lockfile --prefer-offline > "$run/install.log" 2>&1 &
  installed=$!
  until docker version >/dev/null 2>&1; do
    kill -0 "$docker" 2>/dev/null || { tail -5 "$run/docker.log" >&2; exit 1; }
    sleep 0.1
  done
  wait "$installed" || { tail -20 "$run/install.log" >&2; exit 1; }
  node --experimental-strip-types --no-warnings tools/sandbox/linux.ts "$port" "$run" "$mode"
}

main() {
  local act="${1:-}"
  shift || true
  case "$act" in
    prepare | up | drop | left | clean | sweep | hold | enter | inside | work) "$act" "$@" ;;
    *) echo "yard.sh prepare|up|drop|left|clean|sweep" >&2; exit 2 ;;
  esac
  exit
}

main "$@"
