set -eo pipefail
root=$1 base=$2 most=$3 message=$4
cd "$root"
rm -f .git/index.lock
if [ "$(git ls-files -o --exclude-standard -z | tr -dc '\0' | wc -c | tr -d ' ')" -gt "$most" ]; then
  exit 6
fi
git add -A
if ! git diff --cached --quiet HEAD; then
  git -c user.name=raiden -c user.email=raiden@users.noreply.github.com \
    -c core.hooksPath=/dev/null -c commit.gpgsign=false \
    commit -q --no-verify -m "$message"
elif [ "$(git rev-parse HEAD)" = "$base" ]; then
  exit 7
fi
git rev-parse HEAD
