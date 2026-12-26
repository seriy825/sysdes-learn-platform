#!/usr/bin/env bash
# Usage: load.sh <virtual users> <duration>
. "$(dirname "$0")/common.sh"

require_running api
USERS=$(docker compose exec -T db psql -tAc 'SELECT coalesce(max(id), 0) FROM users')
[ "$USERS" -gt 0 ] || die 'The database is empty. Run make seed.'
export USERS VUS=$1 DURATION=$2
docker compose --progress quiet run --rm k6
