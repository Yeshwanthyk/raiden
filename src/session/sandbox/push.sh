set -eo pipefail
root=$1 repo=$2 branch=$3 head=$4
cd "$root"
git -c core.hooksPath=/dev/null -c http.postBuffer=104857600 \
  push -q --no-verify "https://github.com/$repo.git" "$head:refs/heads/$branch"
