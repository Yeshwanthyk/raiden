pid="$1/.git/raiden/run/$2"
if [ -f "$pid" ]; then
  child=$(cat "$pid")
  kill -TERM -- "-$child" 2> /dev/null && echo stopped
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 -- "-$child" 2> /dev/null || exit 0
    sleep 0.2
  done
  kill -KILL -- "-$child" 2> /dev/null
fi
exit 0
