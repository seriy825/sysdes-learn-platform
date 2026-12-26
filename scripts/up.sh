#!/usr/bin/env bash
# Builds, migrates and starts the project of the current folder. Arguments: extra compose options.
. "$(dirname "$0")/common.sh"

ensure_env
project=$(project_name)

while read -r other_dir; do
  [ "$other_dir" = "$PWD" ] || [ ! -d "$other_dir" ] || die "Проект $project уже создан из другой папки: $other_dir.
Удалите его контейнеры, данные останутся: (cd $other_dir && docker compose --profile '*' down)
Или задайте в $lab_dir/.env другой COMPOSE_PROJECT_NAME и другие порты."
done < <(docker ps --all --filter "label=com.docker.compose.project=$project" \
  --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u)

for port in $(docker compose "$@" config | sed -n 's/^ *published: "\([1-9][0-9]*\)"$/\1/p'); do
  owner=$(docker ps --filter "publish=$port" --format \
    '{{.Label "com.docker.compose.project"}} {{.Label "com.docker.compose.project.working_dir"}} {{.Names}}' |
    grep -v "^$project " | head -1 || true)
  [ -z "$owner" ] && continue
  read -r other_project other_dir other_name <<<"$owner"
  [ -d "${other_dir:-}" ] || die "Порт $port занят контейнером ${other_name:-$other_project}. Остановите его или задайте другой порт в $lab_dir/.env."
  die "Порт $port занят: запущен проект $other_project, папка $other_dir.
Остановите его: (cd $other_dir && docker compose --profile '*' down)
Или задайте другой порт в $lab_dir/.env."
done

docker compose "$@" up -d --build --wait --remove-orphans
echo "Готово: http://localhost:$(docker compose port web 3000 | head -1 | sed 's/.*://')"
if [ -z "${SEEDS_NEXT:-}" ] && [ "$(docker compose exec -T db psql -tAc 'SELECT EXISTS (SELECT 1 FROM users)')" = f ]; then
  echo 'База пустая. Заполните её: make seed'
fi
