root=$1 dir=$2 id=$3 command=$4
cd "$dir" || exit 1
set -m
bash -c "$command" < /dev/null &
child=$!
pid="$root/.git/raiden/run/$id"
echo "$child" > "$pid"
{ wait "$child"; } 2> /dev/null
code=$?
rm -f "$pid"
exit "$code"
