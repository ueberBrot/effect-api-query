#!/bin/sh
# Runs at the end of an agent's turn. Skips the check when no file changed since it last passed.
input=$(cat)
cd "$(git rev-parse --show-toplevel)" || exit 0

checked=$(git rev-parse --git-path last-checked-tree)
index=$(git rev-parse --git-path check-changes-index)

tree() {
  cp "$(git rev-parse --git-path index)" "$index"
  GIT_INDEX_FILE=$index git add -A
  GIT_INDEX_FILE=$index git write-tree
}

before=$(tree)
[ -s "$checked" ] && [ "$before" = "$(cat "$checked")" ] && exit 0

# Reuses the result when `vp run check` or `vp run quality` already passed for these files.
if NO_COLOR=1 vp run check >/dev/null 2>&1; then
  echo "$before" >"$checked"
  exit 0
fi

rm -f "$checked"

# The fixes change files, so the next turn checks the result.
output=$(NO_COLOR=1 vp run check --fix 2>&1) && exit 0

# The agent already got the errors once in this turn. The next turn checks again.
case $input in *'"stop_hook_active":true'* | *'"stop_hook_active": true'*) exit 0 ;; esac

echo "$output" >&2
exit 2
