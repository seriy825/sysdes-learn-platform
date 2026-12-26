# System design на практике

Маленький интернет-магазин, на котором разбираются проблемы роста. В каждом уроке приложение работает, но что-то в нём не выдерживает объёма данных или нагрузки. Вы находите причину, исправляете код и доказываете результат измерением.

Стек: NestJS (Express), Next.js, PostgreSQL, k6, Prometheus и Grafana. Всё запускается в Docker.

| Урок | Тема |
|---|---|
| [01](labs/01-baseline/README.md) | Baseline: нагрузка, percentiles, метрики, поиск медленного места |
| [02](labs/02-indexes/README.md) | Индексы и планы запросов |

## Что нужно

- Docker с Compose v2 и `make`. Node.js и `psql` ставить не нужно. На Windows работайте внутри WSL.
- От 8 ГБ RAM. Контейнер БД ограничен 2 ГБ, API 512 МБ.
- От 2 ядер CPU, лучше 4: БД может занимать 2 ядра, API и k6 по одному.
- Около 15 ГБ диска: база с WAL занимает 4-5 ГБ, остальное образы и кеш сборки.

## Быстрый старт

```bash
cp .env.example .env
make up
make seed
```

Откройте http://localhost:3000. `make seed` создаёт 1 млн пользователей, 100 тыс. товаров, 5 млн заказов и около 15 млн позиций. На нашей машине (4 CPU, лимит БД 2 CPU и 2 ГБ) это заняло 2,5 минуты. Для быстрой проверки есть малый профиль: `make seed PROFILE=small`. Уроки рассчитаны на полный.

То же без `make`:

```bash
cp .env.example .env
docker compose up -d --build --wait
docker compose exec -T db psql -v profile=full -v reset=0 -f /sql/seed.sql
```

## Команды

| `make` | Что делает | Команда Docker |
|---|---|---|
| `make up` | собрать и запустить | `docker compose up -d --build --wait` |
| `make up-observability` | то же плюс Prometheus и Grafana | `docker compose --profile observability up -d --build --wait` |
| `make down` | остановить, данные сохранить | `docker compose --profile '*' down` |
| `make destroy` | остановить и **удалить данные** | `docker compose --profile '*' down --volumes` |
| `make ps`, `make logs` | состояние, логи API | `docker compose ps`, `docker compose logs -f api` |
| `make seed` | заполнить пустую базу | `docker compose exec -T db psql -v profile=full -v reset=0 -f /sql/seed.sql` |
| `make reset` | **удалить строки** и заполнить заново | то же с `-v reset=1` |
| `make load` | нагрузка k6, есть `VUS=5 DURATION=60s` | `docker compose run --rm k6` |
| `make top-queries` | топ SQL по суммарному времени | `docker compose exec -T db psql -f /sql/top-queries.sql` |
| `make reset-stats` | обнулить статистику SQL | `docker compose exec db psql -c 'SELECT pg_stat_statements_reset()'` |
| `make explain USER_ID=1` | планы запросов «Моих заказов» | `docker compose run --rm tools node dist/cli/explain.js --user 1` |
| `make psql` | консоль PostgreSQL | `docker compose exec db psql` |
| `make migration NAME=AddSomething` | создать файл миграции | см. ниже |
| `make migrate` | применить миграции | `docker compose build migrate && docker compose run --rm migrate` |
| `make migrate-down` | откатить последнюю миграцию | `docker compose build migrate`, затем `docker compose run --rm migrate node node_modules/typeorm/cli.js migration:revert -d dist/database/data-source.js` |
| `make check LAB=02` | проверить решение урока | `docker compose run --rm tools node dist/cli/check-lab.js 02` |
| `make test` | интеграционные тесты на отдельной базе | `docker compose -f docker-compose.test.yml run --rm --build api-test` |
| `make lint` | линтеры и проверка типов | `docker compose -f docker-compose.test.yml run --rm --build --no-deps api-lint`, так же `web-lint` |

Файл миграции без `make`:

```bash
docker compose run --rm --no-deps --user "$(id -u):$(id -g)" \
  -v "$PWD/apps/api/src/migrations:/migrations" \
  migrate node node_modules/typeorm/cli.js migration:create /migrations/AddSomething
```

После `docker compose -f docker-compose.test.yml run` остаётся тестовая база. Её убирает `docker compose -f docker-compose.test.yml down --volumes`. `make test` делает это сам.

С малым профилем при запуске k6 без `make` укажите число пользователей: `USERS=10000 docker compose run --rm k6`.

## Как проходит урок

1. Прочитайте README урока и воспроизведите симптом.
2. Найдите причину инструментами: нагрузка, дашборд, `make top-queries`, `make explain`.
3. Застряли: открывайте подсказки по одной, они идут от общих к конкретным.
4. Исправьте код, примените миграцию, запустите `make check`.
5. Ответьте на вопросы для интервью вслух, потом откройте ответы.

Готовое решение лежит в папке `solution` урока. Загляните туда после своей попытки.

## Структура

```
apps/api         NestJS: API, миграции, проверки уроков
apps/web         Next.js: каталог, товар, «Мои заказы»
db               SQL для заполнения базы и статистики
labs             уроки
load             сценарий k6
observability    Prometheus и дашборд Grafana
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

Демо-пользователи есть в обоих профилях: `1` тяжёлый (60 000 заказов, в малом профиле 5 000), `2` обычный (12 заказов), `3` без заказов.

## Развёртывание на сервере

> **Внимание.** Заголовок `X-User-Id` это демонстрационная подмена пользователя, а не аутентификация. Любой может отправить любой номер, увидеть чужие заказы и создать заказ. На публичном сервере держите только демо-данные.

На сервере нужны Docker, этот репозиторий и `.env`:

1. Скопируйте `.env.example` в `.env` и замените оба пароля. Пароль базы задаётся при первом создании тома: позже одной правки `.env` мало.
2. Подберите `DB_CPUS`, `DB_MEMORY` и `API_CPUS`. Docker не запустит контейнер, которому обещано больше ядер, чем есть на сервере.
3. Запустите `docker compose up -d --build`. Миграции применит отдельный контейнер `migrate` до старта API.
4. Заполните базу той же командой, что в быстром старте.

Наружу открыт только `WEB_PORT`. База, Prometheus и Grafana слушают `127.0.0.1`, к ним можно подключиться через SSH-туннель: `ssh -L 3001:127.0.0.1:3001 user@server`. HTTPS здесь нет, его добавляет reverse proxy перед web.

В pipeline для проверки кода подходят те же команды, что в `make lint` и `make test`.
