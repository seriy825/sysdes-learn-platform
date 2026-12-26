#!/usr/bin/env bash
# Builds, migrates and starts the project of the current folder. Arguments: extra compose options.
. "$(dirname "$0")/common.sh"

ensure_env
project=$(project_name)

for port in $(docker compose "$@" config | sed -n 's/^ *published: "\([1-9][0-9]*\)"$/\1/p'); do
  owner=$(docker ps --filter "publish=$port" --format \
    '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}} {{.Names}}' |
    grep -v "^$project " | head -1 || true)
  [ -z "$owner" ] && continue
  read -r other_project other_dir other_name <<<"$owner"
  [ -d "${other_dir:-}" ] || die "Port $port is used by container ${other_name:-$other_project}.
Set another port in $lab_dir/.env or, if the container is yours, stop it."
  die "Port $port is used by project $other_project, folder $other_dir
Set another port in $lab_dir/.env or, if that stack is yours, stop it (the data stays):
(cd $other_dir && docker compose --profile '*' down)"
done

docker compose "$@" up -d --build --wait --remove-orphans
echo "Ready: http://localhost:$(docker compose port web 3000 | head -1 | sed 's/.*://')"
if [ -z "${SEEDS_NEXT:-}" ] && [ "$(docker compose exec -T db psql -tAc 'SELECT EXISTS (SELECT 1 FROM users)')" = f ]; then
  echo 'The database is empty. Run make seed'
fi
