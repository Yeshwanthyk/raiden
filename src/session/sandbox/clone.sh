set -eo pipefail
root=$1 repo=$2 branch=$3
shift 3
mkdir -p "$root"
cd "$root"
find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +
remote="https://github.com/$repo.git"
git clone -q --filter=blob:none --single-branch --no-tags --no-checkout \
  -c url."http://github.internal/$repo.git".insteadOf="$remote" \
  -c user.name=raiden -c user.email=raiden@users.noreply.github.com \
  "$remote" . 2> >(grep -v 'appear to have cloned an empty repository' >&2)
if ! head=$(git rev-parse -q --verify 'HEAD^{commit}'); then
  echo "$repo has no default branch to start from." >&2
  exit 3
fi
default=$(git symbolic-ref --short HEAD)
printf '%s\n' node_modules .pnpm-store /.raiden/ >> .git/info/exclude
git update-ref refs/raiden/base "$head"
if [ "$#" -gt 0 ]; then
  git sparse-checkout init --cone
  if [ "$#" -gt 1 ] || [ "$1" != "." ]; then
    git sparse-checkout set --skip-checks -- "$@"
  fi
fi
git checkout -q -b "$branch"
mkdir -p .git/raiden/run
: > .git/raiden/ready
printf '%s %s\n' "$head" "$default"
