#!/usr/bin/env bash
# Usage: verify-lab.sh [seed profile]. Works in its own compose project on fresh volumes and leaves
# the files, the database and the running containers of the lesson alone.
. "$(dirname "$0")/common.sh"

step() { printf '\n=== %s\n' "$1"; }

files_state() {
  git -C "$root" ls-files --cached --others --exclude-standard "$lab_dir" | sort -u |
    while read -r file; do [ ! -f "$root/$file" ] || echo "$(git hash-object "$root/$file") $file"; done
}

schema_state() {
  # pg_dump puts a random token into its restrict lines.
  docker compose exec -T db pg_dump --schema-only | grep -Ev '^\\(un)?restrict '
  docker compose exec -T db psql -tAc 'SELECT name FROM migrations ORDER BY id'
}

expect_check() {
  local status=0
  "$root/scripts/check.sh" || status=$?
  [ "$status" -eq "$1" ] || die "ПРОВЕРКА УРОКА НЕ ПРОЙДЕНА: make check вернул $status, ожидался $1."
}

applied=no
cleanup() {
  [ "$applied" = no ] || git -C "$root" apply --reverse "$patch" || true
  docker compose --profile '*' down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm -f "$COMPOSE_PROJECT_NAME-api" "$COMPOSE_PROJECT_NAME-web" >/dev/null 2>&1 || true
}

[ -s "$root/$patch" ] || die "Нет готового решения: $patch. Создайте его: make solution-patch."
git -C "$root" apply --check "$patch" ||
  die 'solution.patch не накладывается: он устарел или уже применён (make solution-revert).'

uncommitted=$(git status --porcelain -- . ':(exclude)solution' ':(exclude)README.md')
[ -z "$uncommitted" ] || die "Начало урока отличается от последнего коммита. Закоммитьте или уберите:
$uncommitted"

others=$(docker ps --filter label=com.docker.compose.service=api --format '{{.Label "com.docker.compose.project"}}' | sort -u | xargs)
[ -z "$others" ] || echo "Внимание: запущены $others. Они отнимают CPU и искажают замеры."

ensure_env
# The checksum of the folder lets two clones verify the same lesson at once.
COMPOSE_PROJECT_NAME=$(project_name)-verify-$(pwd | cksum | cut -d ' ' -f 1)
# Port 0 lets Docker choose free ones.
export COMPOSE_PROJECT_NAME WEB_PORT=0 DB_PORT=0 PROMETHEUS_PORT=0 GRAFANA_PORT=0
trap cleanup EXIT
trap 'exit 130' INT TERM

step "Начало урока на чистых томах, проект $COMPOSE_PROJECT_NAME"
files_before=$(files_state)
SEEDS_NEXT=1 "$root/scripts/up.sh"
docker compose exec -T db psql ${1:+-v profile="$1"} -f /sql/seed.sql
schema_before=$(schema_state)

step 'Проверка в начале урока: должна не пройти'
expect_check 1

step 'Готовое решение: проверка должна пройти'
applied=yes
"$root/scripts/solution.sh" apply
expect_check 0

step 'Откат решения'
"$root/scripts/solution.sh" revert
applied=no
diff <(echo "$files_before") <(files_state) || die 'ПРОВЕРКА УРОКА НЕ ПРОЙДЕНА: после отката файлы отличаются.'
diff <(echo "$schema_before") <(schema_state) || die 'ПРОВЕРКА УРОКА НЕ ПРОЙДЕНА: после отката схема базы отличается.'

step "Урок $LAB в порядке: в начале проверка не проходит, с решением проходит, откат возвращает файлы и схему."
