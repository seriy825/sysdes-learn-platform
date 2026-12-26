#!/usr/bin/env bash
# Usage: start.sh [seed profile]. Fresh volumes, the migrations of the last commit, a fresh seed.
. "$(dirname "$0")/common.sh"

changes=$(git status --porcelain -- .)
if [ -n "$changes" ]; then
  git ls-files --error-unmatch compose.yml >/dev/null 2>&1 ||
    die 'The lesson is not committed yet, so there is no start to return to.'
  echo "The lesson folder has uncommitted changes:"
  echo "$changes"
  git stash push --quiet --include-untracked -m "make start: $lab_dir" -- .
  echo 'They are now in git stash. To get them back: git stash pop'
fi

ensure_env
docker compose --profile '*' down --remove-orphans
# The metrics history stays: lesson 01 compares it before and after.
docker volume ls --filter "label=com.docker.compose.project=$(project_name)" \
  --format '{{.Name}} {{.Label "com.docker.compose.volume"}}' |
  awk '$2 != "prometheus-data" && $2 != "grafana-data" { print $1 }' |
  xargs -r docker volume rm >/dev/null
SEEDS_NEXT=1 "$root/scripts/up.sh"
docker compose exec -T db psql ${1:+-v profile="$1"} -f /sql/seed.sql
echo 'Applied the migrations of the last commit:'
docker compose exec -T db psql -tAc "SELECT '  ' || name FROM migrations ORDER BY id"
