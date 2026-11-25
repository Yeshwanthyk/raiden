set -eo pipefail
root=$1 base=$2 most=$3 largest=$4
cd "$root"
if [ ! -f .git/raiden/ready ]; then
  echo 'The checkout is gone.' >&2
  exit 4
fi
git cat-file -e "$base^{commit}" 2> /dev/null || base=$(git rev-parse refs/raiden/base)
dir=$(mktemp -d "$PWD/.git/raiden/save.XXXXXX")
trap 'rm -rf "$dir"' EXIT
read -r count bytes < <(git ls-files -o --exclude-standard -z | node -e '
  const { lstatSync } = require("node:fs");
  const paths = require("node:fs").readFileSync(0, "utf8").split("\0").filter(Boolean);
  const size = (path) => { try { return lstatSync(path).size; } catch { return 0; } };
  console.log(paths.length, paths.reduce((sum, path) => sum + size(path), 0));
')
if [ "$bytes" -gt "$largest" ]; then
  echo "The new files that git does not ignore add up to $((bytes / 1048576)) MB; raiden saves at most $((largest / 1048576)) MB." >&2
  exit 5
fi
full=0
if [ "$count" -gt "$most" ]; then
  full=1
fi
export GIT_INDEX_FILE="$dir/index"
cp -p .git/index "$GIT_INDEX_FILE"
git add -A 2> /dev/null || git ls-files -m -o --exclude-standard -z |
  node -e 'process.stdout.write(require("node:fs").readFileSync(0, "utf8").split("\0").filter((path) => path !== "" && !path.endsWith("/")).map((path) => path + "\0").join(""))' |
  git --literal-pathspecs add -A --pathspec-from-file=- --pathspec-file-nul
tree=$(git write-tree)
head=$(git rev-parse HEAD)
changes=1
if [ "$tree" = "$(git rev-parse 'HEAD^{tree}')" ]; then
  changes=0
fi
git -c core.quotePath=false diff --no-color --no-ext-diff --no-textconv --no-renames --src-prefix=a/ --dst-prefix=b/ "$base" "$tree" > "$dir/patch"
{
  git ls-files -o -i --exclude-standard --directory -z
  git ls-files -o -i --exclude-standard -z -- .raiden
} | node -e '
  const { lstatSync, readFileSync } = require("node:fs");
  const small = (path) => { try { const at = lstatSync(path); return !at.isDirectory() && at.size < 1048576; } catch { return false; } };
  process.stdout.write(readFileSync(0, "utf8").split("\0").filter((path) => path !== "" && !path.endsWith("/") && small(path)).slice(0, 500).map((path) => path + "\0").join(""));
' > "$dir/ignored"
if [ -s "$dir/ignored" ]; then
  git --literal-pathspecs add -f --pathspec-from-file="$dir/ignored" --pathspec-file-nul
fi
save=$(git commit-tree "$(git write-tree)" -p "$head" -m save)
git update-ref refs/raiden/save "$save"
git bundle create -q "$dir/bundle" refs/raiden/save --branches --not refs/raiden/base --remotes=origin 2> "$dir/said" || {
  cat "$dir/said" >&2
  exit 1
}
if [ -f AGENTS.md ]; then
  head -c 262144 AGENTS.md > "$dir/agents"
else
  : > "$dir/agents"
fi
size() {
  wc -c < "$1" | tr -d ' '
}
if [ "$(size "$dir/bundle")" -gt "$largest" ]; then
  echo "The session's changes add up to $(($(size "$dir/bundle") / 1048576)) MB; raiden saves at most $((largest / 1048576)) MB." >&2
  exit 5
fi
if [ "$(size "$dir/patch")" -gt 16777216 ]; then
  : > "$dir/patch"
  full=1
fi
printf 'raiden-save %s %s %s %s %s %s %s %s\n' "$head" "$base" "$changes" "$full" \
  "$(size "$dir/bundle")" "$(size "$dir/patch")" "$(size "$dir/agents")" \
  "$(git symbolic-ref -q --short HEAD || echo -)"
cat "$dir/bundle" "$dir/patch" "$dir/agents"
