#!/usr/bin/env bash
# Lists the lessons and marks the running ones.
. "$(dirname "$0")/common.sh"

running=$(docker ps --filter label=com.docker.compose.service=api --format \
  '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}}' | sort -u)

show() {
  local state
  state=$(awk -v dir="$3" '$2 == dir { printf " [запущен: %s]", $1 }' <<<"$running")
  printf '%-5s %s%s\n' "$1" "$2" "$state"
}

show base 'Здоровое приложение' "$root/base"
for dir in "$root"/labs/*/; do
  dir=${dir%/}
  name=${dir##*/}
  show "${name%%-*}" "$(sed -n '1s/^# [0-9]*\. //p' "$dir/README.md")" "$dir"
done

elsewhere=$(awk -v root="$root/" 'NF && index($2, root) != 1 { print "  " $1 ", папка " $2 }' <<<"$running")
[ -z "$elsewhere" ] || printf '\nЗапущено из других папок:\n%s\n' "$elsewhere"
