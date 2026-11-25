cd "${1:-.}" || exit 1
mode=${2:-run}
marker=.git/raiden/setup
inputs() {
  local file bit
  for file in .agents/setup .nvmrc .node-version .tool-versions pnpm-lock.yaml yarn.lock \
    package-lock.json npm-shrinkwrap.json bun.lock bun.lockb .gitmodules; do
    if [ -f "$file" ]; then
      bit=-
      if [ -x "$file" ]; then bit=x; fi
      printf '%s %s %s\n' "$file" "$bit" "$(git hash-object --no-filters -- "$file")"
    fi
  done
}
edits() {
  local file
  git -c core.quotePath=false diff HEAD --name-only | while IFS= read -r file; do
    printf '%s\t%s\n' "$file" "$(git hash-object --no-filters -- "$file" 2> /dev/null)"
  done
}
differing() {
  diff <(printf '%s\n' "$1") <(printf '%s\n' "$2") | sed -n 's/^[<>] //p' | cut -d "$3" -f 1 |
    sed '/^$/d' | sort -u | paste -s -d , - | sed 's/,/, /g'
}
if [ -f .agents/setup ]; then
  steps=(./.agents/setup)
elif [ -f pnpm-lock.yaml ]; then
  steps=(pnpm install --frozen-lockfile)
elif [ -f yarn.lock ] && [ -f .yarnrc.yml ]; then
  steps=(yarn install --immutable)
elif [ -f yarn.lock ]; then
  steps=(yarn install --frozen-lockfile)
elif [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then
  steps=(npm ci)
elif [ -f bun.lock ] || [ -f bun.lockb ]; then
  steps=(bun install --frozen-lockfile)
else
  if [ "$mode" = run ]; then
    echo '[nothing to set up: no .agents/setup and no lockfile]'
  fi
  exit 0
fi
now=$(inputs)
why=
if [ ! -f "$marker" ]; then
  why='first command in this sandbox'
else
  last=$(cat "$marker")
  if [ "$last" != "$now" ]; then
    why="changed: $(differing "$last" "$now" ' ')"
  fi
fi
if [ "$mode" = check ]; then
  printf '%s' "$why"
  exit 0
fi
echo "[setup: ${steps[*]} (${why:-asked for})]"
if [ -f .agents/setup ] && [ ! -x .agents/setup ]; then
  echo '.agents/setup is not executable. Run chmod +x .agents/setup.' >&2
  exit 126
fi
if ! command -v "${steps[0]}" > /dev/null; then
  echo "${steps[0]} is not installed in this sandbox. Write .agents/setup to install it." >&2
  exit 127
fi
before=$(edits)
if [ -f .agents/setup ]; then
  RAIDEN=1 "${steps[@]}"
else
  CI=1 "${steps[@]}"
fi
code=$?
changed=$(differing "$before" "$(edits)" "$(printf '\t')")
if [ -n "$changed" ]; then
  echo "[setup changed tracked files: $changed]"
fi
if [ "$code" = 0 ]; then
  printf '%s\n' "$now" > "$marker"
fi
exit "$code"
