# Готовые блоки

Инфраструктура для уроков. Блок запускается, только если урок подключил его в своём `compose.yml` через `extends`. Все примеры ниже запускались вместе в одном уроке.

## redis: кеш или очередь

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

По умолчанию `MAXMEMORY=128mb`, `MAXMEMORY_POLICY=allkeys-lru`. Лимит контейнера 256 МБ и 0,5 CPU: при `MAXMEMORY` больше 128 МБ поднимите и `mem_limit`. На диск ничего не сохраняется. Адрес внутри сети: имя сервиса и порт 6379.

## lb: nginx перед несколькими API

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

Браузер по-прежнему обращается только к web. nginx сам находит новые и пересозданные реплики через DNS Docker. Какая реплика ответила, видно в заголовке `X-Upstream` и в логе `docker compose logs lb`. Чтобы k6 и `make check` тоже шли через балансировщик, задайте `BASE_URL: http://lb:3000` сервису `k6` и `API_URL: http://lb:3000` сервису `tools`. Другой алгоритм балансировки: скопируйте `nginx.conf` в урок и подключите его в `volumes` на то же место.

## toxiproxy: медленная или рвущаяся сеть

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

Файл урока `toxiproxy/proxies.json`:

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

Применить изменённый файл без перезапуска: `docker compose run --rm toxiproxy-config`. После перезапуска самого контейнера `toxiproxy` настройки пропадают, их вернёт та же команда или `make up`. Виды toxics перечислены в [документации](https://github.com/Shopify/toxiproxy#toxics).
