#!/usr/bin/env bash
# Exit codes: 0 passed, 1 not passed, 2 the check could not run.
. "$(dirname "$0")/common.sh"

require_running api
# Migrations are left out: they change the database, not the running code.
fingerprint='find dist -name "*.js" ! -path "dist/migrations/*" ! -path "dist/check/*" | sort | xargs cat | sha1sum'
running=$(docker compose exec -T api sh -c "$fingerprint")
current=$(docker compose --progress quiet run --rm -T tools sh -c "$fingerprint")
[ "$running" = "$current" ] || die 'The code in api/ is newer than the running app. Run make up and try again.' 2

docker compose --progress quiet run --rm -T tools node dist/cli/check.js
