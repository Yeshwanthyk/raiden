root=$1 dir=$2 id=$3 command=$4
cd "$dir" || exit 1
logs="$root/.git/raiden/log" log=/dev/null keep=20 half=1000000
[ -d "$logs" ] || mkdir "$logs" 2> /dev/null
{ : > "$logs/$id"; } 2> /dev/null && log="$logs/$id"
ls -t "$logs" 2> /dev/null | tail -n "+$((keep + 1))" | while read -r old; do rm -f "$logs/$old"; done
# The log keeps being written when the reader goes away, and keeps the two ends of a longer output.
exec 3> >(
  NODE_OPTIONS='' exec node -e '
    const { openSync, writeFileSync } = require("node:fs");
    const log = openSync(process.argv[1], "w");
    const half = Number(process.argv[2]);
    const last = [];
    let room = half, held = 0, dropped = false;
    process.stdin.on("data", (chunk) => {
      const first = chunk.subarray(0, room);
      const rest = chunk.subarray(first.length);
      room -= first.length;
      if (first.length > 0) writeFileSync(log, first);
      if (rest.length > 0) {
        last.push(rest);
        held += rest.length;
      }
      while (last.length > 0 && held - last[0].length >= half) {
        held -= last.shift().length;
        dropped = true;
      }
    });
    process.stdin.on("end", () => {
      if (dropped || held > half) writeFileSync(log, "\n[raiden left out the middle of this log]\n");
      writeFileSync(log, Buffer.concat(last).subarray(-half));
    });
  ' "$log" "$half" > /dev/null 2>&1
)
logger=$!
exec 4> >(trap '' PIPE; exec tee /dev/fd/3 2> /dev/null)
exec 5> >(trap '' PIPE; exec 4>&-; exec tee /dev/fd/3 >&2 2> /dev/null)
set -m
bash -c "$command" < /dev/null >&4 2>&5 3>&- 4>&- 5>&- &
child=$!
exec 3>&- 4>&- 5>&-
pid="$root/.git/raiden/run/$id"
echo "$child" > "$pid"
{ wait "$child"; } 2> /dev/null
code=$?
rm -f "$pid"
# Ends at once unless something the command left running still holds its output.
for _ in {1..50}; do
  kill -0 "$logger" 2> /dev/null || break
  sleep 0.02
done
exit "$code"
