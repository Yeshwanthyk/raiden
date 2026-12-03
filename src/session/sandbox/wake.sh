set -eo pipefail
root=$1 repo=$2 branch=$3 base=$4
shift 4
mkdir -p "$root"
cd "$root"
find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +
remote="https://github.com/$repo.git"
git clone -q --filter=blob:none --single-branch --no-tags --no-checkout \
  -c url."http://github.internal/$repo.git".insteadOf="$remote" \
  -c user.name=raiden -c user.email=raiden@users.noreply.github.com \
  "$remote" .
printf '%s\n' node_modules .pnpm-store /.raiden/ >> .git/info/exclude
mkdir -p .git/raiden/run
have() {
  git cat-file -e "$1^{commit}" 2> /dev/null || git fetch -q --depth 1 origin "$1"
}
have "$base"
git update-ref refs/raiden/base "$base"
bundle=$PWD/.git/raiden/in.bundle
cat > "$bundle"
if [ -s "$bundle" ]; then
  for sha in $(LC_ALL=C sed -n -e '/^$/q' -e 's/^-\([0-9a-f]\{40,64\}\).*/\1/p' "$bundle"); do
    have "$sha"
  done
  git fetch -q --no-tags --update-head-ok "$bundle" '+refs/raiden/save:refs/raiden/save' '+refs/heads/*:refs/heads/*'
  head=$(git rev-parse 'refs/raiden/save^')
else
  head=$base
fi
if [ "$#" -gt 0 ]; then
  git sparse-checkout init --cone
  if [ "$#" -gt 1 ] || [ "$1" != "." ]; then
    git sparse-checkout set --skip-checks -- "$@"
  fi
fi
if [ "$branch" = - ]; then
  git checkout -q --detach "$head"
else
  git checkout -q -B "$branch" "$head"
fi
if [ -s "$bundle" ]; then
  git read-tree -m -u HEAD refs/raiden/save
  if git rev-parse -q --verify 'refs/raiden/save^2' > /dev/null; then
    git read-tree --empty
    git show 'refs/raiden/save^2:entries' | git update-index -z --index-info
  else
    git reset -q
  fi
fi
rm -f "$bundle"
: > .git/raiden/ready
