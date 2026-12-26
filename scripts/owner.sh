#!/usr/bin/env bash
# Usage: owner.sh require | note. The Makefile runs it before every command that uses the compose
# project. Another clone may have started a project of the same name: `require` then refuses, `note`
# only says whose project the output is about.
. "$(dirname "$0")/common.sh"

ensure_env
project=$(project_name)

while read -r dir; do
  # Compared as files, because one folder can be reached by several paths.
  if [ ! -d "$dir" ] || [ "$dir" -ef . ]; then continue; fi
  if [ "$1" = note ]; then
    echo "Note: project $project was started from another folder, this is its state: $dir" >&2
    exit
  fi
  die "Project $project belongs to another folder: $dir
No container and no data was touched. To work here at the same time, set in $lab_dir/.env your own
COMPOSE_PROJECT_NAME (for example $project-2), WEB_PORT, DB_PORT, PROMETHEUS_PORT and GRAFANA_PORT.
Only if that stack is yours and you do not need it any more, remove its containers (the data stays):
(cd $dir && docker compose --profile '*' down)"
done < <(docker ps --all --filter "label=com.docker.compose.project=$project" \
  --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u)
