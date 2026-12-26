#!/usr/bin/env bash
# Usage: solution.sh apply | revert | save
. "$(dirname "$0")/common.sh"

in_root() { git -C "$root" "$@"; }

# The names that TypeORM records for the migrations of the patch. The classes are asked, because
# the name comes from the class or from its `name` property, not from the file.
added_migrations() {
  local files
  files=$(in_root apply --summary "$patch" |
    sed -n 's|^ create mode [0-9]* .*/api/src/migrations/\([^/]*\)\.ts$|\1.js|p')
  [ -n "$files" ] || return 0
  docker compose --progress quiet run --rm -T -e FILES="$files" tools node --input-type=module -e '
    for (const file of process.env.FILES.split("\n")) {
      const exported = await import(`${process.cwd()}/dist/migrations/${file}`);
      for (const Migration of new Set(Object.values(exported))) {
        if (typeof Migration === "function") console.log(new Migration().name ?? Migration.name);
      }
    }'
}

[ "$1" = save ] || [ -s "$root/$patch" ] || die "There is no solution yet: $patch."

case "$1" in
  apply)
    if ! in_root apply --check "$patch" 2>/dev/null; then
      ! solution_applied "$patch" || die 'The solution is already applied.'
      in_root apply --check "$patch" || true
      die 'The solution does not fit your files. Remove your changes (make start keeps them in git stash) and try again.'
    fi
    in_root apply "$patch"
    in_root apply --stat "$patch"
    "$root/scripts/up.sh"
    ;;

  revert)
    solution_applied "$patch" || die 'The solution is not applied, or its files were changed after that.'
    require_running db
    added=$(added_migrations)
    applied=$(docker compose exec -T db psql -tAc 'SELECT name FROM migrations ORDER BY id DESC')
    for name in $applied; do
      grep -qxF "$name" <<<"$added" || continue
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
      die 'Commit the start of the lesson first: the patch is built against the last commit.'
    in_root add --all "$lab_dir"
    in_root diff --cached --binary --no-color --no-ext-diff --src-prefix=a/ --dst-prefix=b/ HEAD -- \
      "$lab_dir" ":(exclude)$lab_dir/solution" ":(exclude)$lab_dir/README.md" >"$tmp/patch"
    [ -s "$tmp/patch" ] || die 'There are no uncommitted changes to save.'
    mkdir -p solution
    cp "$tmp/patch" solution/solution.patch
    in_root apply --stat "$patch"
    echo "Saved to $patch. To restore the start of the lesson: make solution-revert"
    ;;
esac
