# System design на практике

Маленький интернет-магазин, на котором разбираются проблемы роста. В каждом уроке приложение работает, но что-то в нём не выдерживает объёма данных, нагрузки или отказа. Вы находите причину, исправляете код и доказываете результат измерением.

Стек: NestJS (Express), Next.js, PostgreSQL, k6, Prometheus и Grafana. Всё запускается в Docker.

## Быстрый старт

В папке репозитория:

```bash
cd labs/02-indexes
make up
make seed
```

Откройте http://localhost:3000. Это приложение для первых двух уроков. Начните с [урока 01](labs/01-baseline/README.md): в нём вы найдёте медленное место, а в [уроке 02](labs/02-indexes/README.md) исправите его.

`make seed` создаёт 1 млн пользователей, 100 тыс. товаров, 5 млн заказов и около 15 млн позиций. На нашей машине (4 CPU, лимит БД 2 CPU и 2 ГБ) это заняло 2,5 минуты.

То же без `make`:

```bash
cd labs/02-indexes
cp .env.example .env
docker compose up -d --wait
docker compose exec -T db psql -f /sql/seed.sql
```

### Что нужно

- Docker с Compose v2, `git` и `make`. Node.js и `psql` ставить не нужно. На Windows работайте внутри WSL. Путь к папке репозитория не должен содержать пробелов.
- От 8 ГБ RAM. Контейнер БД ограничен 2 ГБ, API 512 МБ.
- От 2 ядер CPU, лучше 4: БД может занимать 2 ядра, API и k6 по одному.
- Около 15 ГБ диска: база с WAL занимает 4-5 ГБ, остальное образы и кеш сборки. У каждого урока своя база, ненужную удаляет `make destroy`.

Проверено на Linux amd64 с Docker 29 и Compose 5.8. На других платформах (arm64, macOS, Windows) не проверяли.

## Уроки

Каждый урок лежит в своей папке со своей копией API, своей базой и своим compose-проектом. Порты у всех одинаковые, поэтому одновременно запускайте один урок. Если порт занят, `make up` скажет, какой проект его держит. Чтобы запустить тот же урок из второй копии репозитория, задайте в её `.env` другой `COMPOSE_PROJECT_NAME` и другие порты.

| № | Тема | Статус |
|---|---|---|
| 01 | [Baseline: load testing и базовая observability](labs/01-baseline/README.md) | готов |
| 02 | [Индексы и query plans](labs/02-indexes/README.md) | готов |
| 03 | [N+1 queries](docs/topics.md#03-n1-queries) | в плане |
| 04 | [Pagination: offset vs keyset (cursor)](docs/topics.md#04-pagination-offset-vs-keyset-cursor) | в плане |
| 05 | [Connection pooling](docs/topics.md#05-connection-pooling) | в плане |
| 06 | [Race conditions: overselling склада](docs/topics.md#06-race-conditions-overselling-склада) | в плане |
| 07 | [Idempotency](docs/topics.md#07-idempotency) | в плане |
| 08 | [Stateless scaling и load balancing](docs/topics.md#08-stateless-scaling-и-load-balancing) | в плане |
| 09 | [Caching: cache-aside и invalidation](docs/topics.md#09-caching-cache-aside-и-invalidation) | в плане |
| 10 | [Cache stampede (thundering herd) и hot keys](docs/topics.md#10-cache-stampede-thundering-herd-и-hot-keys) | в плане |
| 11 | [Файлы: object storage, HTTP caching, CDN](docs/topics.md#11-файлы-object-storage-http-caching-cdn) | в плане |
| 12 | [Next.js: rendering и caching](docs/topics.md#12-nextjs-rendering-и-caching) | в плане |
| 13 | [Queues и background jobs](docs/topics.md#13-queues-и-background-jobs) | в плане |
| 14 | [Rate limiting](docs/topics.md#14-rate-limiting) | в плане |
| 15 | [Search](docs/topics.md#15-search) | в плане |
| 16 | [Denormalization, materialized views, агрегаты](docs/topics.md#16-denormalization-materialized-views-агрегаты) | в плане |
| 17 | [Read replicas и replication lag](docs/topics.md#17-read-replicas-и-replication-lag) | в плане |
| 18 | [Zero-downtime migrations](docs/topics.md#18-zero-downtime-migrations) | в плане |
| 19 | [Partitioning](docs/topics.md#19-partitioning) | в плане |
| 20 | [Sharding и consistent hashing](docs/topics.md#20-sharding-и-consistent-hashing) | в плане |
| 21 | [Timeouts, retries, circuit breaker, graceful degradation](docs/topics.md#21-timeouts-retries-circuit-breaker-graceful-degradation) | в плане |
| 22 | [Transactional outbox и events](docs/topics.md#22-transactional-outbox-и-events) | в плане |
| 23 | [Multi-step processes: saga и компенсации](docs/topics.md#23-multi-step-processes-saga-и-компенсации) | в плане |
| 24 | [Realtime: статус заказа (SSE / WebSocket)](docs/topics.md#24-realtime-статус-заказа-sse--websocket) | в плане |
| 25 | [Observability 2: distributed tracing, SLO, alerts](docs/topics.md#25-observability-2-distributed-tracing-slo-alerts) | в плане |
| 26 | [Failover, availability и consistency (CAP)](docs/topics.md#26-failover-availability-и-consistency-cap) | в плане |

### Как проходит урок

1. Прочитайте README урока и воспроизведите симптом.
2. Найдите причину инструментами: нагрузка, дашборд, `make top-queries`, `make explain`.
3. Застряли: открывайте подсказки по одной, они идут от общих к конкретным.
4. Исправьте код в папке урока, запустите `make up` (для одной миграции хватит `make migrate`), затем `make check`.
5. Ответьте на вопросы для интервью вслух, потом откройте ответы.

Готовое решение лежит в папке `solution` урока. Загляните туда после своей попытки. `make start` вернёт урок к началу: создаст базу заново (графики Prometheus и Grafana сохранятся), а незакоммиченные файлы уберёт в `git stash` и скажет об этом. Закоммиченные правки он не отменяет.

## Команды

В папке урока или `base` команды работают как есть. Из корня добавьте номер: `make up LAB=02`, для здорового приложения `make up LAB=base`. Команды Docker из правой колонки запускайте в папке урока.

| `make` | Что делает | Команда Docker |
|---|---|---|
| `make labs` | уроки и что сейчас запущено | |
| `make up` | собрать, применить миграции, запустить | `docker compose up -d --wait` |
| `make up-observability` | то же плюс Prometheus и Grafana | `docker compose --profile observability up -d --wait` |
| `make down` | остановить, данные сохранить | `docker compose --profile '*' down` |
| `make destroy` | остановить и **удалить данные** | `docker compose --profile '*' down --volumes` |
| `make ps`, `make logs` | состояние, логи API | `docker compose ps`, `docker compose logs -f api` |
| `make seed` | заполнить пустую базу | `docker compose exec -T db psql -f /sql/seed.sql` |
| `make reset` | **удалить строки** и заполнить заново | `docker compose exec -T db psql -v reset=1 -f /sql/seed.sql` |
| `make start` | вернуть начало урока, **база создаётся заново** | |
| `make load` | нагрузка k6, есть `VUS=5 DURATION=60s` | `docker compose run --rm k6` |
| `make top-queries` | топ SQL по суммарному времени | `docker compose exec -T db psql -f /sql/top-queries.sql` |
| `make reset-stats` | обнулить статистику SQL | `docker compose exec db psql -c 'SELECT pg_stat_statements_reset()'` |
| `make explain USER_ID=1` | планы запросов «Моих заказов» | `docker compose run --rm tools node dist/cli/explain.js --user 1` |
| `make psql` | консоль PostgreSQL | `docker compose exec db psql` |
| `make migration NAME=AddSomething` | создать файл миграции | см. ниже |
| `make migrate` | применить миграции | `docker compose run --rm migrate` |
| `make migrate-down` | откатить последнюю миграцию | `docker compose run --rm tools node dist/cli/migrate-down.js` |
| `make check` | проверить решение урока | `docker compose run --rm tools node dist/cli/check.js` |
| `make solution`, `make solution-revert` | применить и откатить готовое решение | |
| `make test`, `make lint` | тесты на отдельной базе, линтеры и типы | см. ниже |

Профиль данных выбирает урок. Другой можно задать явно: `make seed PROFILE=small` (10 тыс. пользователей, 50 тыс. заказов), `medium` (100 тыс., 500 тыс.) или `full`. Без `make` это `-v profile=small`, а для k6 тогда нужно число пользователей: `USERS=10000 docker compose run --rm k6`. Проверки и числа урока рассчитаны на его профиль.

`make check` сначала убеждается, что запущен последний код из `api/`. Команда Docker этого не делает: после правок в коде сначала выполните `docker compose up -d --wait`.

Файл миграции без `make`:

```bash
docker compose run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/api/src/migrations:/migrations" \
  tools node node_modules/typeorm/cli.js migration:create /migrations/AddSomething
```

Тесты и линтеры без `make`. Имя проекта зависит от папки, поэтому уроки и копии репозитория не мешают друг другу:

```bash
TEST="docker compose -f compose.test.yml -p sysdes-test-$(pwd | cksum | cut -d ' ' -f 1)"
$TEST run --rm --build api-test
$TEST run --rm --build --no-deps api-lint
$TEST down --volumes --rmi local
```

## Структура

```
base             здоровое приложение, его можно развернуть на сервере
  api            NestJS: API, миграции, общие проверки
  web            Next.js: каталог, товар, «Мои заказы»
  db             SQL для заполнения базы и статистики
  load           сценарий k6
  observability  Prometheus и дашборд Grafana
  blocks         готовые Redis, балансировщик и Toxiproxy для уроков
labs             уроки: README, своя копия api, compose.yml, solution
docs             список тем и руководство автора уроков
scripts          логика команд make и шаблон урока
```

Браузер обращается только к web. Next.js передаёт `/api/*` в контейнер API внутри сети Docker. Метрики API отдаёт на отдельном порту 9464, доступном только внутри этой сети.

| Метод | Путь | Что делает |
|---|---|---|
| GET | `/api/health` | состояние API и базы |
| GET | `/api/products?page=&limit=` | страница каталога |
| GET | `/api/products/:id` | товар |
| GET | `/api/users/me` | текущий пользователь |
| GET | `/api/users/orders?limit=&status=` | последние заказы с товарами |
| POST | `/api/orders` | заказ: `{"items":[{"productId":1,"quantity":2}]}` |

```bash
curl -H 'X-User-Id: 2' 'http://localhost:3000/api/users/orders?limit=5'
```

Демо-пользователи есть во всех профилях: `1` тяжёлый (60 000 заказов, в `medium` 20 000, в `small` 5 000), `2` обычный (12 заказов), `3` без заказов.

Хотите добавить урок? Начните с `make new-lab LAB=03 SLUG=n-plus-one` и [руководства автора](docs/lesson-guide.md).

## Развёртывание на сервере

> **Внимание.** Заголовок `X-User-Id` — это демонстрационная подмена пользователя, а не аутентификация. Любой может отправить любой номер, увидеть чужие заказы и создать заказ. На публичном сервере держите только демо-данные.

Развернуть можно здоровое приложение (`base`) или любой урок: шаги одинаковые, отличается папка. На сервере нужны Docker и этот репозиторий целиком, потому что уроки берут сервисы из `base`.

1. `cd base` или `cd labs/02-indexes`.
2. Скопируйте `.env.example` в `.env` и замените оба пароля. Пароль базы задаётся при первом создании тома: позже одной правки `.env` мало.
3. Подберите `DB_CPUS`, `DB_MEMORY` и `API_CPUS`. Docker не запустит контейнер, которому обещано больше ядер, чем есть на сервере.
4. `docker compose up -d --wait`. Миграции применит отдельный контейнер `migrate` до старта API.
5. `docker compose exec -T db psql -f /sql/seed.sql`. Для маленького сервера добавьте `-v profile=small`.

**Обновление.** `git pull`, затем снова `docker compose up -d --wait`: образы соберутся из нового кода, новые миграции применятся. Пока контейнеры заменяются, возможен короткий перерыв в работе сайта. Команда `down` тома не удаляет, `down --volumes` удаляет.

Наружу открыт только `WEB_PORT`. База, Prometheus и Grafana слушают `127.0.0.1`, к ним можно подключиться через SSH-туннель: `ssh -L 3001:127.0.0.1:3001 user@server`.

**Чего не хватает для публичного сервера:**

- **HTTPS.** Поставьте перед web reverse proxy с сертификатом, а `WEB_PORT` закройте файрволом.
- **Ограничение запросов.** Любой может слать `POST /api/orders` без остановки: раскупить склад и заполнить диск. Нужен лимит на reverse proxy.
- **Бэкапы.** Их никто не делает. Для демо-данных хватит повторного `seed`, для всего остального настройте `pg_dump` по расписанию и проверьте восстановление.
- **Оповещения.** Графики есть, но о сбое никто не сообщит.

В pipeline для проверки кода подходят те же команды, что в `make lint` и `make test`.
