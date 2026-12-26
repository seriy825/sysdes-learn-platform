# Ready-made blocks

Infrastructure for lessons. A block runs only if a lesson includes it in its `compose.yml` with `extends`. All the examples below were run together in one lesson.

## redis: cache or queue

```yaml
services:
  cache:
    extends: { file: ../../base/blocks/redis/compose.yml, service: redis }
    environment:
      MAXMEMORY: 32mb

  queue-redis:
    extends: { file: ../../base/blocks/redis/compose.yml, service: redis }
    environment:
      MAXMEMORY_POLICY: noeviction
```

The defaults are `MAXMEMORY=128mb` and `MAXMEMORY_POLICY=allkeys-lru`. The container is limited to 256 MB and 0.5 CPU: if `MAXMEMORY` is above 128 MB, raise `mem_limit` too. Nothing is saved to disk. The address inside the network is the service name and port 6379.

## lb: nginx in front of several APIs

```yaml
services:
  api:
    extends: { file: ../../base/compose.yml, service: api }
    build: ./api
    deploy:
      replicas: 3

  lb:
    extends: { file: ../../base/blocks/lb/compose.yml, service: lb }

  web:
    extends: { file: ../../base/compose.yml, service: web }
    environment:
      API_URL: http://lb:3000
    depends_on:
      lb: { condition: service_healthy }
```

The browser still talks only to web. nginx finds new and recreated replicas by itself through Docker DNS. The `X-Upstream` header and the `docker compose logs lb` log show which replica answered. To send k6 and `make check` through the load balancer too, set `BASE_URL: http://lb:3000` for the `k6` service and `API_URL: http://lb:3000` for the `tools` service.

What nginx does with a request:

- **WebSocket** upgrades pass through. A connection without data from the API for 60 s is closed, so let the server ping more often than that.
- **Bodies** up to 10 MB are accepted, larger ones get 413. The API has its own limit: 100 kB for JSON, the default of Express.
- **Bodies through `web`**, with or without this block, are cut at about 10 MB without an error: the API gets a shorter body with a matching `Content-Length`, and only the log of `web` has a warning. This is the default of the Next.js proxy, so an upload lesson must raise `experimental.proxyClientMaxBodySize` in `next.config.ts` of its own `web/` or send the files past `web`.
- **Responses** are buffered: nginx may hold a part back until it has more. For a stream, for example Server-Sent Events, send the response header `X-Accel-Buffering: no`; it switches buffering off for this response only. If the stream goes through `web`, add `Cache-Control: no-cache, no-transform`, otherwise the compression of Next.js holds it back.
- **A failed replica**: GET is repeated on another one, a POST that was already sent is not and ends in 502. A GET can still get 502 if the list of replicas changes during its retry, which is rare. After 3 failures within 1 s a replica gets no requests for 1 s.

For other limits or another balancing algorithm, copy `nginx.conf` to the lesson, change the copy and mount it at the same path; it replaces the one of the block:

```yaml
  lb:
    extends: { file: ../../base/blocks/lb/compose.yml, service: lb }
    volumes:
      - ./lb/nginx.conf:/etc/nginx/nginx.conf:ro
```

After a change of the file: `docker compose restart lb`.

## toxiproxy: a slow or unstable network

```yaml
services:
  api:
    extends: { file: ../../base/compose.yml, service: api }
    build: ./api
    environment:
      DB_HOST: toxiproxy
    depends_on:
      toxiproxy-config: { condition: service_completed_successfully }

  toxiproxy:
    extends: { file: ../../base/blocks/toxiproxy/compose.yml, service: toxiproxy }

  toxiproxy-config:
    extends: { file: ../../base/blocks/toxiproxy/compose.yml, service: toxiproxy-config }
    volumes:
      - ./toxiproxy:/config:ro
```

The lesson file `toxiproxy/proxies.json`:

```json
[
  {
    "name": "db",
    "listen": "0.0.0.0:5432",
    "upstream": "db:5432",
    "toxics": [{ "type": "latency", "attributes": { "latency": 20 } }]
  }
]
```

To apply a changed file without a restart: `docker compose run --rm toxiproxy-config`. `make up` applies it too. Only what differs from the file is changed: new toxics also act on open connections, and a proxy loses its connections only if it is removed or its `listen`, `upstream` or `enabled` changes, or if the toxic itself closes them, as `timeout` does when it is removed. After a restart of the `toxiproxy` container itself the settings are lost; the same command or `make up` restores them. The kinds of toxics are listed in the [documentation](https://github.com/Shopify/toxiproxy#toxics).
