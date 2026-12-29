root=$1 repo=$2 branch=$3
shift 3
mkdir -p "$root"
cd "$root"
find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +
obtain "$repo" HEAD "${1:+--filter=blob:none}"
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
fill "$root" "$repo"
printf '%s %s\n' "$head" "$default"
