set -eo pipefail
join() {
  local name
  for name in "$1"/pack-*.pack; do
    [ -f "$name" ] || return 0
    name=$(basename "$name" .pack)
    : > "$2/$name.promisor"
    for part in pack idx; do
      mv "$1/$name.$part" "$2/$name.$part.new"
      mv "$2/$name.$part.new" "$2/$name.$part"
    done
  done
}
have() {
  git cat-file -e "$1^{commit}" 2> /dev/null || git fetch -q --depth 1 origin "$1"
}
obtain() {
  local repo=$1 want=$2 filter=$3
  remote="https://github.com/$repo.git"
  local route=(-c url."http://github.internal/$repo.git".insteadOf="$remote")
  side=$(mktemp -d)
  {
    git init -q --bare "$side/files"
    git -C "$side/files" remote add origin "$remote"
    git -C "$side/files" "${route[@]}" fetch -q --no-tags --depth 1 $filter origin "$want"
  } > /dev/null 2>&1 < /dev/null &
  files=$!
  trap 'kill "$files" 2> /dev/null || true; wait "$files" 2> /dev/null || true; rm -rf "$side"' EXIT
  git clone -q --filter=tree:0 --single-branch --no-tags --no-checkout \
    "${route[@]}" -c user.name=raiden -c user.email=raiden@users.noreply.github.com \
    "$remote" . 2> >(grep -v 'appear to have cloned an empty repository' >&2)
  git config remote.origin.partialclonefilter blob:none
  if [ "$want" != HEAD ]; then
    have "$want"
  fi
  if wait "$files"; then
    join "$side/files/objects/pack" .git/objects/pack
  fi
}
fill() {
  nohup nice -n 19 bash -c "$(declare -f join)"'
    set -e
    side=$(mktemp -d)
    trap '\''rm -rf "$side"'\'' EXIT
    remote="https://github.com/$2.git"
    git clone -q --bare --filter=blob:none --single-branch --no-tags \
      -c url."http://github.internal/$2.git".insteadOf="$remote" "$remote" "$side/history"
    [ -f "$1/.git/raiden/ready" ]
    join "$side/history/objects/pack" "$1/.git/objects/pack"
  ' fill "$1" "$2" < /dev/null > /dev/null 2>&1 &
}
