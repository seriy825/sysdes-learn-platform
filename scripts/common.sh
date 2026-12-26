# Sourced by the other scripts. They run in the folder of a lesson or of base.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
lab_dir=${PWD#"$root"/}
patch=$lab_dir/solution/solution.patch

die() {
  echo "$1" >&2
  exit "${2:-1}"
}

ensure_env() {
  [ -f .env ] && return
  cp .env.example .env
  echo "Создан $lab_dir/.env из .env.example."
}

project_name() {
  docker compose config | sed -n 's/^name: //p'
}

require_running() {
  docker compose exec -T "$1" true 2>/dev/null || die 'Приложение не запущено. Выполните make up.' 2
}
