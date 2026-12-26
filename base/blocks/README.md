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

The browser still talks only to web. nginx finds new and recreated replicas by itself through Docker DNS. The `X-Upstream` header and the `docker compose logs lb` log show which replica answered. To send k6 and `make check` through the load balancer too, set `BASE_URL: http://lb:3000` for the `k6` service and `API_URL: http://lb:3000` for the `tools` service. For another balancing algorithm, copy `nginx.conf` to the lesson and mount it in `volumes` at the same path.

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

To apply a changed file without a restart: `docker compose run --rm toxiproxy-config`. After a restart of the `toxiproxy` container itself the settings are lost; the same command or `make up` restores them. The kinds of toxics are listed in the [documentation](https://github.com/Shopify/toxiproxy#toxics).
