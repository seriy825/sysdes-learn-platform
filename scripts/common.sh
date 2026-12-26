# Sourced by the other scripts. They run in the folder of a lesson or of base.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
lab_dir=${PWD#"$root"/}
patch=$lab_dir/solution/solution.patch

die() {
  echo "$1" >&2
  exit "${2:-1}"
}

# File names with non-ASCII characters are printed as they are.
git() { command git -c core.quotePath=false "$@"; }

ensure_env() {
  [ -f .env ] && return
  cp .env.example .env
  echo "Created $lab_dir/.env from .env.example."
}

project_name() {
  docker compose config | sed -n 's/^name: //p'
}

require_running() {
  docker compose exec -T "$1" true 2>/dev/null || die 'The app is not running. Run make up.' 2
}

# Usage: solution_applied <path of the patch from the root>
solution_applied() {
  git -C "$root" apply --reverse --check "$1" 2>/dev/null
}
