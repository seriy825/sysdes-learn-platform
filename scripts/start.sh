#!/usr/bin/env bash
# Usage: start.sh [seed profile]. Fresh volumes, the migrations of the last commit, a fresh seed.
. "$(dirname "$0")/common.sh"

changes=$(git status --porcelain -- .)
if [ -n "$changes" ]; then
  git ls-files --error-unmatch compose.yml >/dev/null 2>&1 ||
    die 'Урок ещё не закоммичен, возвращаться некуда.'
  echo "В папке урока есть незакоммиченные изменения:"
  echo "$changes"
  git stash push --quiet --include-untracked -m "make start: $lab_dir" -- .
  echo 'Они убраны в git stash. Вернуть их: git stash pop'
fi

ensure_env
docker compose --profile '*' down --volumes --remove-orphans
SEEDS_NEXT=1 "$root/scripts/up.sh"
docker compose exec -T db psql ${1:+-v profile="$1"} -f /sql/seed.sql
echo 'Применены миграции из последнего коммита:'
docker compose exec -T db psql -tAc "SELECT '  ' || name FROM migrations ORDER BY id"
