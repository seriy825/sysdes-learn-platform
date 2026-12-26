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
  [ "$status" -eq "$1" ] || die "LESSON NOT VERIFIED: make check returned $status, expected $1."
}

applied=no
cleanup() {
  [ "$applied" = no ] || git -C "$root" apply --reverse "$patch" || true
  docker compose --profile '*' down --volumes --remove-orphans >/dev/null 2>&1 || true
  # By label, because the solution may have added services that compose no longer knows.
  docker image ls --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" | sort -u |
    xargs -r docker image rm -f >/dev/null 2>&1 || true
}

[ -s "$root/$patch" ] || die "There is no solution: $patch. Create it with make solution-patch."
! solution_applied "$patch" || die 'The solution is applied. Restore the start of the lesson first: make solution-revert'
uncommitted=$(git status --porcelain -- . ':(top)base' ':(exclude)solution' ':(exclude)README.md')
[ -z "$uncommitted" ] || die "verify-lab tests the last commit of the lesson and of base/. Commit or remove these changes:
$uncommitted"
[ ! -e compose.override.yml ] || die "$lab_dir/compose.override.yml changes what is verified. Remove or rename it."
git -C "$root" apply --check "$patch" || die 'solution.patch does not fit the start of the lesson, it is out of date.'

others=$(docker ps --filter label=com.docker.compose.service=api --format '{{.Label "com.docker.compose.project"}}' | sort -u | xargs)
[ -z "$others" ] || echo "Warning: also running: $others. Every running stack, even the one of this lesson, takes CPU time and distorts the measurements."

ensure_env
# The checksum of the folder lets two clones verify the same lesson at once.
COMPOSE_PROJECT_NAME=$(project_name)-verify-$(pwd | cksum | cut -d ' ' -f 1)
# Port 0 lets Docker choose free ones.
export COMPOSE_PROJECT_NAME WEB_PORT=0 DB_PORT=0 PROMETHEUS_PORT=0 GRAFANA_PORT=0
trap cleanup EXIT
trap 'exit 130' INT TERM

step "Start of the lesson on fresh volumes, project $COMPOSE_PROJECT_NAME"
files_before=$(files_state)
SEEDS_NEXT=1 "$root/scripts/up.sh"
docker compose exec -T db psql ${1:+-v profile="$1"} -f /sql/seed.sql
schema_before=$(schema_state)

step 'Check at the start: must fail'
expect_check 1

step 'Solution: the check must pass'
applied=yes
"$root/scripts/solution.sh" apply
expect_check 0

step 'Revert of the solution'
"$root/scripts/solution.sh" revert
applied=no
diff <(echo "$files_before") <(files_state) || die 'LESSON NOT VERIFIED: the files differ after the revert.'
diff <(echo "$schema_before") <(schema_state) || die 'LESSON NOT VERIFIED: the database schema differs after the revert.'

step "Lesson $LAB is verified: the check fails at the start and passes with the solution, the revert restores files and schema."
