#!/usr/bin/env bash
# Usage: solution.sh apply | revert | save
. "$(dirname "$0")/common.sh"

in_root() { git -C "$root" "$@"; }

# TypeORM knows a migration by its class name, which ends with a timestamp. Newest first.
added_migrations() {
  awk '/^--- /{ added = ($2 == "/dev/null") }
       /^\+\+\+ /{ migration = added && $2 ~ /\/api\/src\/migrations\// }
       migration && match($0, /^\+export (default )?class [A-Za-z0-9_]+/) {
         name = substr($0, 1, RLENGTH); sub(/.* /, "", name)
         print substr(name, length(name) - 12), name
       }' "$root/$patch" | sort -r | cut -d ' ' -f 2
}

[ "$1" = save ] || [ -s "$root/$patch" ] || die "Готового решения пока нет: $patch."

case "$1" in
  apply)
    if ! in_root apply --check "$patch" 2>/dev/null; then
      in_root apply --reverse --check "$patch" 2>/dev/null && die 'Готовое решение уже применено.'
      in_root apply --check "$patch" || true
      die 'Готовое решение не накладывается на ваши файлы. Уберите свои правки (make start сохранит их в git stash) и повторите.'
    fi
    in_root apply "$patch"
    in_root apply --stat "$patch"
    "$root/scripts/up.sh"
    ;;

  revert)
    in_root apply --reverse --check "$patch" 2>/dev/null ||
      die 'Готовое решение не применено, или его файлы потом изменились.'
    require_running db
    applied=$(docker compose exec -T db psql -tAc 'SELECT name FROM migrations')
    for name in $(added_migrations); do
      grep -qx "$name" <<<"$applied" || continue
      docker compose --progress quiet run --rm -T tools node dist/cli/migrate-down.js "$name"
    done
    in_root apply --reverse "$patch"
    # The rebuilt image no longer knows the migrations of the solution.
    "$root/scripts/up.sh"
    ;;

  save)
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    # A copy of the index lets git see new files without staging anything.
    cp "$(in_root rev-parse --path-format=absolute --git-path index)" "$tmp/index"
    export GIT_INDEX_FILE=$tmp/index
    in_root ls-files --error-unmatch "$lab_dir/compose.yml" >/dev/null 2>&1 ||
      die 'Сначала закоммитьте начало урока: патч строится от последнего коммита.'
    in_root add --all "$lab_dir"
    in_root -c core.quotePath=false diff --cached --binary --no-color --no-ext-diff \
      --src-prefix=a/ --dst-prefix=b/ HEAD -- \
      "$lab_dir" ":(exclude)$lab_dir/solution" ":(exclude)$lab_dir/README.md" >"$tmp/patch"
    [ -s "$tmp/patch" ] || die 'Незакоммиченных правок нет, сохранять нечего.'
    mkdir -p solution
    cp "$tmp/patch" solution/solution.patch
    in_root apply --stat "$patch"
    echo "Сохранено в $patch. Вернуть начало урока: make solution-revert"
    ;;
esac
