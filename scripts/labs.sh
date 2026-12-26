#!/usr/bin/env bash
# Lists the lessons and marks the running ones.
. "$(dirname "$0")/common.sh"

root=$(cd "$root" && pwd -P)
running=$(docker ps --filter label=com.docker.compose.service=api --format \
  '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}}' | sort -u |
  while read -r project dir; do
    echo "$project $(cd "$dir" 2>/dev/null && pwd -P || echo "$dir")"
  done)

show() {
  local state
  state=$(awk -v dir="$3" '$2 == dir { printf " [running: %s]", $1 }' <<<"$running")
  printf '%-5s %s%s\n' "$1" "$2" "$state"
}

show base 'Healthy app' "$root/base"
for dir in "$root"/labs/*/; do
  dir=${dir%/}
  name=${dir##*/}
  show "${name%%-*}" "$(sed -n '1s/^# [0-9]*\. //p' "$dir/README.md")" "$dir"
done

elsewhere=$(awk -v root="$root/" 'NF && index($2, root) != 1 { print "  " $1 ", folder " $2 }' <<<"$running")
[ -z "$elsewhere" ] || printf '\nRunning from other folders:\n%s\n' "$elsewhere"
