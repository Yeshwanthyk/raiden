set -eo pipefail
root=$1 repo=$2 branch=$3 head=$4 replace=$5
cd "$root"
spec="$head:refs/heads/$branch"
if [ "$replace" = "replace" ]; then
  spec="+$spec"
fi
git -c core.hooksPath=/dev/null -c http.postBuffer=104857600 \
  push -q --no-verify "https://github.com/$repo.git" "$spec"
