# Курс System Design: список тем

Дата исследования: 2026-12-26. Приложение: маленький e-commerce (users, products, orders, order_items), Next.js + NestJS + PostgreSQL + Redis, всё в Docker Compose.

Обозначения ресурсов: ✅ страница открыта и просмотрена; 🔎 URL видел только в поисковой выдаче.

## Как читать метрики и масштаб

- Все цифры «до / после» это **цели (targets), а не измерения, пока лаба их не измерила**. Platformer и tester обязаны снять фактический baseline на своей машине и зафиксировать пороги от него.
- Машина: 4 CPU, 16 GB RAM. Load generator (k6) работает на ней же и отнимает CPU, поэтому ему тоже нужен лимит.
- **Профиль S (в репозитории `PROFILE=full`):** 1M users, 100k products, 5M orders, ~15M order_items. Seed прямо в БД (`generate_series` / `COPY`), с перекосом: есть «тяжёлые» пользователи и «горячие» товары.
- **Профиль L (опционально, для тем 19-20):** 10M users, 30M orders, 60M order_items. Нужно заметно больше диска и времени на seed (размер не измерен).
- **«10M / 100M users» на одной машине это симуляция:** урезаем `mem_limit` / `cpus` у PostgreSQL, чтобы данные не помещались в память; поднимаем RPS; добавляем latency через Toxiproxy. 100M users реально не воспроизводим: воспроизводим *механизм* проблемы.
- Реплики и шарды на одном хосте делят CPU и диск. Выигрыш виден только если у каждого контейнера свой маленький лимит `cpus`, и это не доказательство прироста на реальном железе.

## Оглавление

| Уровень | Темы |
|---|---|
| L1. До 1M users, один сервер: запросы и корректность | 01-07 |
| L2. До ~10M: горизонтальное масштабирование и разгрузка БД | 08-15 |
| L3. 10M-100M: масштабирование данных | 16-20 |
| L4. Reliability и distributed systems | 21-26 |
| Подготовка к интервью | классические задачи, порядок ответа, оценки нагрузки |

---

# L1. До 1M users

## 01. Baseline: load testing и базовая observability
- **Симптом:** «сайт тормозит», но неизвестно, где: `GET /api/products`, `/api/users/orders`, главная.
- **Причина:** нет метрик, percentiles, structured logs и нагрузочного сценария.
- **Куда смотреть:** RPS, p50/p95/p99, error rate; `pg_stat_statements`; correlation id в логах; k6 thresholds.
- **Паттерны и trade-off:** RED/USE метрики, load test как регрессия. Цена: overhead, объём логов.
- **Воспроизведение и метрика:** k6 со смешанным сценарием против профиля S. До: нет цифр. После: дашборд Prometheus/Grafana и топ-5 запросов по total time.
- **Интервью:** «API стал медленным. С чего начнёте?»
- **На работе:** всегда, до любой оптимизации. Не строить полный observability stack для прототипа без пользователей.
- **Prerequisites:** нет.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/pgstatstatements.html (official) · ✅ https://grafana.com/docs/k6/latest/using-k6/thresholds/ (official) · ✅ https://grafana.com/docs/opentelemetry/instrument/node/

## 02. Индексы и query plans
- **Симптом:** `GET /api/users/orders` отвечает сотни миллисекунд и дольше.
- **Причина:** Seq Scan по `orders` и `order_items`; нет составного индекса под `WHERE` + `ORDER BY`. PostgreSQL не создаёт индексы на foreign key автоматически.
- **Куда смотреть:** `EXPLAIN (ANALYZE, BUFFERS)`; порядок колонок (equality, затем sort/range); covering index; лишние индексы.
- **Паттерны и trade-off:** B-tree, composite/partial/covering index. Чтение быстрее, записи дороже, индекс занимает диск и память.
- **Воспроизведение и метрика:** профиль `full`, индексов нет. В уроке: `make load` с 5 VU, p95 маршрута 4241 ms → 6 ms; `make check` с 10 параллельными запросами, порог p95 200 ms (измерено 11 800 ms в начале и 36 ms с решением). 50 VU не нужны: до исправления RPS почти не растёт уже между 5 и 10 VU. В плане Index Scan вместо Seq Scan.
- **Интервью:** «Какой индекс нужен для "мои последние заказы" и почему такой порядок колонок?»
- **На работе:** самая частая причина медленного запроса. Не индексировать маленькие таблицы и колонки «на всякий случай», особенно при write-heavy нагрузке.
- **Prerequisites:** 01.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/indexes-multicolumn.html (official; там же про skip scan) · ✅ https://www.postgresql.org/docs/current/using-explain.html (official) · ✅ https://use-the-index-luke.com/

## 03. N+1 queries
- **Симптом:** страница «Мои заказы» с товарами делает 100+ SQL-запросов на один HTTP-запрос.
- **Причина:** ORM или цикл догружает связи по одной записи.
- **Куда смотреть:** лог SQL, число запросов на request; JOIN, `IN (...)` batch, eager loading, DataLoader.
- **Паттерны и trade-off:** batching. Большой JOIN может дублировать строки и тянуть лишнее; два запроса с `IN` иногда лучше.
- **Воспроизведение и метрика:** Toxiproxy +1-2 ms между api и БД (на localhost проблема почти не видна). Ориентир: 100+ запросов и p95 300 ms → 2-3 запроса и <50 ms.
- **Интервью:** «Что такое N+1 и как его обнаружить в production?»
- **На работе:** любые списки со связями через ORM. Не склеивать всё в один гигантский JOIN ради «одного запроса».
- **Prerequisites:** 01, 02.
- **Ресурсы:** ✅ https://www.prisma.io/docs/orm/prisma-client/queries/query-optimization-performance (official) · ✅ https://use-the-index-luke.com/sql/join/nested-loops-join-n1-problem

## 04. Pagination: offset vs keyset (cursor)
- **Симптом:** `GET /api/products?page=5000` намного медленнее первой страницы; в ленте дубли и пропуски.
- **Причина:** `OFFSET` читает и выбрасывает пропущенные строки; вставки сдвигают окно; `COUNT(*)` по всей таблице.
- **Куда смотреть:** keyset по `(created_at, id)` и индекс под него; нужен ли точный total.
- **Паттерны и trade-off:** cursor pagination. Быстро и стабильно, но нет прыжка на произвольную страницу.
- **Воспроизведение и метрика:** профиль S, глубокие страницы. Ориентир: p95 сотни ms → <30 ms независимо от глубины.
- **Интервью:** «Спроектируйте API пагинации ленты.»
- **На работе:** большие списки, экспорт, infinite scroll. Для маленькой админки с номерами страниц offset нормален.
- **Prerequisites:** 02.
- **Ресурсы:** ✅ https://use-the-index-luke.com/no-offset · ✅ https://www.postgresql.org/docs/current/indexes-multicolumn.html (official) · ✅ https://wiki.postgresql.org/images/3/35/Pagination_Done_the_PostgreSQL_Way.pdf

## 05. Connection pooling
- **Симптом:** под нагрузкой все endpoints дают 500 `too many clients already` или ждут соединение.
- **Причина:** каждое соединение PostgreSQL это отдельный процесс; сумма app pools превышает `max_connections`; долгие транзакции держат соединения.
- **Куда смотреть:** размер pool × число инстансов; `pg_stat_activity`; PgBouncer transaction mode и что в нём не работает (session `SET`, `LISTEN`, session advisory locks; prepared statements только protocol-level и с `max_prepared_statements` > 0).
- **Паттерны и trade-off:** pooling, fail fast по acquire timeout. Transaction mode экономит соединения, но забирает session-фичи.
- **Воспроизведение и метрика:** `max_connections=30`, pool 50, k6 200 VU. Error rate >0 → 0; соединений на БД ≤20-30.
- **Интервью:** «10 инстансов сервиса и один Postgres: как управлять соединениями?»
- **На работе:** после масштабирования инстансов и в serverless. Не ставить PgBouncer, пока хватает пула в приложении.
- **Prerequisites:** 01.
- **Ресурсы:** ✅ https://www.pgbouncer.org/features.html (official) · ✅ https://www.pgbouncer.org/config.html (official) · ✅ https://node-postgres.com/features/pooling (official; возврат клиента в pool) · ✅ https://node-postgres.com/apis/pool (official; `max` по умолчанию 10, `connectionTimeoutMillis` по умолчанию 0, то есть без timeout)

## 06. Race conditions: overselling склада
- **Симптом:** параллельные `POST /api/orders` на последний товар продают больше, чем есть; `stock < 0`.
- **Причина:** read-modify-write в приложении при Read Committed.
- **Куда смотреть:** atomic `UPDATE ... SET stock = stock - $n WHERE stock >= $n`; `SELECT ... FOR UPDATE`; optimistic locking по version; isolation levels и retry на SQLSTATE 40001; deadlocks и порядок блокировок.
- **Паттерны и trade-off:** pessimistic vs optimistic locking. Блокировки дают очередь на горячей строке, optimistic даёт retries.
- **Воспроизведение и метрика:** stock=100, 500 параллельных заказов. До: продано >100. После: ровно 100, отрицательных остатков нет.
- **Интервью:** «Продажа билетов: как не продать одно место дважды?»
- **На работе:** остатки, балансы, бронирования, купоны. Не брать distributed lock, если хватает одной транзакции в одной БД.
- **Prerequisites:** 01.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/transaction-iso.html (official) · ✅ https://www.postgresql.org/docs/current/explicit-locking.html (official)

## 07. Idempotency
- **Симптом:** двойной клик или retry после обрыва сети создают два заказа / два платежа на `POST /api/orders`.
- **Причина:** клиент не знает, прошёл ли запрос, а сервер не распознаёт повтор.
- **Куда смотреть:** `Idempotency-Key`; unique constraint; запись ключа в той же транзакции; сохранённый ответ; параллельные запросы с одним ключом; TTL; тот же ключ с другим body.
- **Паттерны и trade-off:** idempotency key, natural idempotency. Нужны хранилище ключей и политика их жизни.
- **Воспроизведение и метрика:** Toxiproxy обрывает ответ, клиент повторяет; 1000 заказов с 10% повторов. Дубликаты >0 → 0.
- **Интервью:** «Как сделать платёжный API безопасным для повторов?»
- **На работе:** платежи, webhooks, consumers очередей. Не нужно для GET и естественно идемпотентных операций.
- **Prerequisites:** 06.
- **Ресурсы:** ✅ https://docs.stripe.com/api/idempotent_requests (official) · ✅ https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header-09 (IETF draft, не RFC)

# L2. До ~10M users

## 08. Stateless scaling и load balancing
- **Симптом:** после запуска 3 копий api пользователя «разлогинивает», загруженные файлы то есть, то нет.
- **Причина:** sessions и файлы в памяти/на диске одного инстанса; одна копия Node занимает в основном одно ядро для JS.
- **Куда смотреть:** вынести state в Redis / JWT / object storage; nginx upstream (round-robin, `least_conn`); health/readiness checks; graceful shutdown; почему sticky sessions это костыль.
- **Паттерны и trade-off:** horizontal scaling, L7 load balancer. Появляются сетевые зависимости; сам LB может стать single point of failure.
- **Воспроизведение и метрика:** api с `cpus: 0.5`, реплики 1 → 4 за nginx. Ориентир: RPS растёт примерно в 2.5-3.5 раза, если БД не узкое место. Учесть: nginx должен переразрешать DNS реплик (`resolve`) или перезапускаться.
- **Интервью:** «Как масштабировать web-слой и где хранить сессии?»
- **На работе:** HA и zero-downtime deploy. Не масштабировать вширь, когда упираетесь в БД.
- **Prerequisites:** 01, 05.
- **Ресурсы:** ✅ https://nginx.org/en/docs/http/ngx_http_upstream_module.html (official) · ✅ https://docs.docker.com/reference/compose-file/deploy/ (official) · ✅ https://nextjs.org/docs/app/guides/self-hosting (official)

## 09. Caching: cache-aside и invalidation
- **Симптом:** `GET /api/products/:id` и главная нагружают БД одними и теми же чтениями; после наивного кеша видна старая цена.
- **Причина:** hot data читается из БД каждый раз; нет стратегии invalidation.
- **Куда смотреть:** read/write ratio; cache-aside, TTL, delete после commit; гонка «старое значение записано после invalidation»; eviction policy; hit ratio.
- **Паттерны и trade-off:** cache-aside (сравнить с write-through/write-behind). Скорость против свежести и сложности.
- **Воспроизведение и метрика:** Zipf-распределение чтений, `cpus: 1` у БД. Hit ratio >90%, QPS в БД падает в разы, p95 ориентир 80 ms → <10 ms.
- **Интервью:** «Как инвалидировать кеш при изменении цены?»
- **На работе:** read-heavy и терпимо к небольшой устарелости. Не кешировать остаток при оформлении заказа и не лечить кешем отсутствующий индекс.
- **Prerequisites:** 02, 08.
- **Ресурсы:** ✅ https://redis.io/docs/latest/develop/use-cases/cache-aside/nodejs/ (official) · ✅ https://github.com/donnemartin/system-design-primer

## 10. Cache stampede (thundering herd) и hot keys
- **Симптом:** раз в TTL p99 главной резко растёт, БД получает сотни одинаковых запросов.
- **Причина:** популярный ключ истёк, все запросы одновременно идут в БД; одинаковые TTL.
- **Куда смотреть:** single-flight lock, TTL jitter, stale-while-revalidate, early refresh, `proxy_cache_lock`.
- **Паттерны и trade-off:** request coalescing. Ожидание на lock или выдача устаревших данных.
- **Воспроизведение и метрика:** тяжёлый запрос (~500 ms), TTL 10 s, 500 RPS. Запросов в БД на одно истечение: сотни → 1; p99 без пиков.
- **Интервью:** «Что будет, когда истечёт самый горячий ключ?»
- **На работе:** дорогие запросы + высокий RPS. Не нужно при низком трафике.
- **Prerequisites:** 09.
- **Ресурсы:** ✅ https://redis.io/blog/how-to-tame-the-thundering-herd-problem/ (official blog) · ✅ https://redis.io/docs/latest/develop/use-cases/cache-aside/nodejs/ (official) · ✅ https://nginx.org/en/docs/http/ngx_http_proxy_module.html (official)

## 11. Файлы: object storage, HTTP caching, CDN
- **Симптом:** картинки товаров идут через API, забивают CPU/сеть; загрузка большого файла роняет память.
- **Причина:** файлы проксируются приложением и лежат на локальном диске; нет `Cache-Control`.
- **Куда смотреть:** S3-compatible storage, presigned URLs, immutable имена с hash, ETag, edge cache.
- **Паттерны и trade-off:** large blobs мимо backend, CDN. Invalidation сложнее; presigned URL это bearer token.
- **Воспроизведение и метрика:** SeaweedFS (S3 API) + nginx `proxy_cache` как «edge» + Toxiproxy latency до origin. **Настоящей географии нет, это симуляция.** Байты через api → ~0; hit ratio edge >90%.
- **Важно:** в репозитории MinIO написано «THIS REPOSITORY IS NO LONGER MAINTAINED», репозиторий архивирован владельцем 25 апреля 2026 и доступен только для чтения; community edition распространяется только исходным кодом; в качестве альтернатив названы AIStor Free и AIStor Enterprise (✅ https://github.com/minio/minio). Поэтому берём SeaweedFS.
- **Интервью:** «Как устроить upload и раздачу фото?»
- **На работе:** любые пользовательские файлы. Не нужен CDN для внутреннего инструмента в одном регионе.
- **Prerequisites:** 08.
- **Ресурсы:** ✅ https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html (official) · ✅ https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching · ✅ https://github.com/seaweedfs/seaweedfs (official)

## 12. Next.js: rendering и caching
- **Симптом:** страница товара рендерится долго (waterfall запросов); после изменения цены разные инстансы показывают разное; персональные данные рискуют попасть в общий кеш.
- **Причина:** последовательные `await`; всё динамическое или наоборот закешировано; по умолчанию кеш локален для инстанса.
- **Куда смотреть:** Server vs Client Components, `<Suspense>` streaming, `Promise.all`, Cache Components (`use cache`, `cacheLife`, `cacheTag`, `revalidateTag`), shared cache handler, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `deploymentId`, отключение buffering в nginx.
- **Паттерны и trade-off:** static / cached / streaming rendering (PPR). TTFB и нагрузка против свежести и сложности.
- **Воспроизведение и метрика:** 2 инстанса Next за nginx, искусственная latency api 200 ms. TTFB ориентир 600 ms → <100 ms; после `revalidateTag` оба инстанса отдают новую цену.
- **Интервью:** «SSR, SSG, ISR, streaming: что выбрать для страницы товара и кабинета?»
- **На работе:** публичный SEO-трафик. Для закрытой админки сложные режимы кеша не нужны. Конкретные API зависят от версии Next.js, зафиксировать версию.
- **Prerequisites:** 08, 09, 11.
- **Ресурсы:** ✅ https://nextjs.org/docs/app/getting-started/caching (official) · ✅ https://nextjs.org/docs/app/getting-started/fetching-data (official) · ✅ https://nextjs.org/docs/app/guides/self-hosting (official)

## 13. Queues и background jobs
- **Симптом:** `POST /api/orders` длится 3 s (email, PDF invoice) и падает, если email-сервис лежит.
- **Причина:** долгая и ненадёжная работа внутри HTTP-запроса.
- **Куда смотреть:** BullMQ producer/worker, retries с backoff, dead-letter/failed jobs, идемпотентность job, queue depth, backpressure.
- **Паттерны и trade-off:** async processing. Eventual consistency; доставка at-least-once, нужен мониторинг. Для очереди отдельный Redis с `maxmemory-policy noeviction`: документация BullMQ называет это единственной настройкой, гарантирующей корректную работу очередей (✅ https://docs.bullmq.io/guide/going-to-production).
- **Воспроизведение и метрика:** mock email с задержкой 2 s и 10% ошибок. p95 `POST /api/orders` 2+ s → <200 ms; потерянных писем 0 после рестарта worker.
- **Интервью:** «Что вынести в очередь и что делать, если worker упал посередине?»
- **На работе:** email, отчёты, обработка медиа. Не выносить то, чей результат нужен пользователю прямо в ответе.
- **Prerequisites:** 07.
- **Ресурсы:** ✅ https://docs.bullmq.io/patterns/idempotent-jobs (official) · ✅ https://docs.bullmq.io/guide/retrying-failing-jobs (official) · ✅ https://docs.bullmq.io/guide/nestjs/ (official) · ✅ https://docs.bullmq.io/guide/going-to-production (official)

## 14. Rate limiting
- **Симптом:** бот долбит `POST /api/auth/login` и поиск, обычные пользователи получают timeouts.
- **Причина:** нет квот; in-memory limiter на каждом инстансе считает отдельно.
- **Куда смотреть:** token bucket vs sliding window, ключ (IP/user), атомарность в Redis (Lua), ответ 429 и `Retry-After`, fail-open vs fail-closed.
- **Паттерны и trade-off:** distributed rate limiter. Защита против ложных блокировок (NAT) и зависимости от Redis.
- **Воспроизведение и метрика:** один «абузивный» k6-сценарий + обычные. p95 обычных возвращается к baseline; лимит соблюдается суммарно по 3 инстансам.
- **Интервью:** «Спроектируйте rate limiter.» (классический вопрос)
- **На работе:** публичные и дорогие endpoints. Грубую защиту лучше ставить на proxy/CDN, а не писать самим.
- **Prerequisites:** 08.
- **Ресурсы:** ✅ https://redis.io/docs/latest/develop/use-cases/rate-limiter/nodejs/ (official) · ✅ https://docs.nestjs.com/security/rate-limiting (official)

## 15. Search
- **Симптом:** `GET /api/products?q=...` с `ILIKE '%...%'` занимает секунды, нет ранжирования и опечаток.
- **Причина:** B-tree не помогает при wildcard в начале; поиск требует другого индекса.
- **Куда смотреть:** сначала PostgreSQL full text search (GIN, tsvector) и `pg_trgm`; потом, когда нужен отдельный search engine и как его синхронизировать.
- **Паттерны и trade-off:** inverted index. Отдельный движок даёт возможности, но добавляет eventual consistency и эксплуатацию.
- **Воспроизведение и метрика:** 100k-1M products. p95 секунды → <100 ms.
- **Интервью:** «Как сделать поиск по каталогу и держать индекс актуальным?»
- **На работе:** каталоги, документы. Не тащить Elasticsearch/OpenSearch, пока хватает Postgres.
- **Prerequisites:** 02, 04.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/textsearch-tables.html (official; tsvector и GIN) · ✅ https://www.postgresql.org/docs/current/textsearch-controls.html (official; ранжирование `ts_rank`, оно может быть дорогим) · ✅ https://www.postgresql.org/docs/current/pgtrgm.html (official; `ILIKE` по индексу и похожесть для опечаток)

# L3. 10M-100M users (симуляция)

## 16. Denormalization, materialized views, агрегаты
- **Симптом:** dashboard «top products / выручка за месяц» выполняется 10+ s и тормозит checkout.
- **Причина:** каждый раз агрегируются миллионы строк; индекс не убирает объём работы.
- **Куда смотреть:** materialized view, summary table, инкрементальное обновление через job, допустимая устарелость; hot counter row; идея CQRS.
- **Паттерны и trade-off:** precomputation / read model. Быстрое чтение против устаревания и двойной логики записи. `REFRESH` стоит ресурсов. `REFRESH MATERIALIZED VIEW CONCURRENTLY` не блокирует чтение, но требует хотя бы один `UNIQUE` index только по колонкам (не по выражению, без `WHERE`) и уже заполненный view (✅ https://www.postgresql.org/docs/current/sql-refreshmaterializedview.html).
- **Воспроизведение и метрика:** профиль S, запрос по всем order_items под нагрузкой checkout. 10 s → <50 ms; p95 checkout возвращается к baseline.
- **Интервью:** «Как показывать счётчики и топы в реальном времени на большом объёме?»
- **На работе:** отчёты, ленты, рейтинги. Не нужно, если запрос редкий и его можно запустить ночью или на replica.
- **Prerequisites:** 02, 13.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/sql-refreshmaterializedview.html (official) · ✅ https://github.com/donnemartin/system-design-primer

## 17. Read replicas и replication lag
- **Симптом:** primary перегружен чтениями; после включения replica пользователь не видит только что созданный заказ в `GET /api/users/orders`.
- **Причина:** streaming replication по умолчанию асинхронна.
- **Куда смотреть:** read/write splitting, read-your-writes (чтение с primary после записи, LSN), `pg_stat_replication`, уровни `synchronous_commit`.
- **Паттерны и trade-off:** primary-replica. Масштабирует **чтения, не записи**; свежесть против latency записи.
- **Воспроизведение и метрика:** 1 primary + 1-2 replicas, у каждой свой лимит CPU; lag имитируем `recovery_min_apply_delay = '2s'`. Пропавших «своих» заказов >0 → 0; CPU primary падает.
- **Интервью:** «Пользователь не видит свой комментарий после публикации. Почему и что делать?»
- **На работе:** read-heavy, отчёты, HA. Не добавлять, пока не исчерпаны индексы и кеш.
- **Prerequisites:** 05, 09.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/warm-standby.html (official) · ✅ https://www.postgresql.org/docs/current/runtime-config-replication.html (official)

## 18. Zero-downtime migrations
- **Симптом:** deploy с `CREATE INDEX` или изменением колонки останавливает `POST /api/orders`.
- **Причина:** обычный `CREATE INDEX` берёт на таблицу `SHARE` lock: он конфликтует с `ROW EXCLUSIVE`, который берут `INSERT` / `UPDATE` / `DELETE` / `MERGE`, поэтому записи ждут до конца построения, а чтения идут (✅ https://www.postgresql.org/docs/current/explicit-locking.html , ✅ https://www.postgresql.org/docs/current/sql-createindex.html); часть `ALTER TABLE` берёт тяжёлый lock; старый и новый код работают одновременно.
- **Куда смотреть:** `CREATE INDEX CONCURRENTLY` (вне транзакции, может оставить INVALID index), `lock_timeout`, expand/contract, batched backfill.
- **Паттерны и trade-off:** expand-contract. Безопасно, но несколько deploy вместо одного.
- **Воспроизведение и метрика:** миграция большой таблицы под k6. Ошибки и пауза записей секунды-минуты → 0 ошибок, p99 без провала.
- **Интервью:** «Как переименовать колонку в таблице на 100M строк без простоя?»
- **На работе:** любой production с живым трафиком. Для маленькой БД с maintenance window это лишняя работа.
- **Prerequisites:** 02, 08.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/sql-createindex.html (official) · ✅ https://www.postgresql.org/docs/current/sql-altertable.html (official) · ✅ https://www.postgresql.org/docs/current/explicit-locking.html (official)

## 19. Partitioning
- **Симптом:** `orders` растёт без конца: удаление старых данных через `DELETE` идёт часами и создаёт bloat; VACUUM и отчёты за последний месяц дорожают.
- **Причина:** одна огромная таблица и её индексы; hot данные перемешаны со старыми.
- **Что partitioning даёт:** быстрый `DETACH`/`DROP` вместо массового `DELETE`; partition pruning для запросов с фильтром по partition key; maintenance по частям; меньшие «горячие» индексы, лучше помещающиеся в память.
- **Чего НЕ даёт:** сам по себе **не ускоряет хорошо проиндексированный point lookup**. Запрос без partition key обходит индексы всех partitions и может стать медленнее. Unique/primary key обязан включать partition key. Это не sharding: сервер тот же.
- **Куда смотреть:** range по `created_at`, `EXPLAIN` и pruning, число partitions, миграция без простоя.
- **Паттерны и trade-off:** declarative partitioning. Retention и locality против сложности схемы и ограничений на constraints.
- **Воспроизведение и метрика:** профиль S/L, `mem_limit` БД меньше размера таблицы. Удаление месяца: минуты → <1 s; отчёт за месяц читает в разы меньше buffers; point lookup **не должен измениться** (проверить и показать честно).
- **Интервью:** «Чем partitioning отличается от sharding? Когда он не поможет?»
- **На работе:** time-series, логи, заказы с retention. Документация советует думать о нём, когда таблица больше RAM сервера.
- **Prerequisites:** 02, 04, 18.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/ddl-partitioning.html (official) · ✅ https://www.postgresql.org/docs/current/sql-altertable.html (official; `DETACH PARTITION ... CONCURRENTLY`: более слабый lock, нельзя в транзакции и при наличии default partition)

## 20. Sharding и consistent hashing
- **Симптом:** primary упирается в записи: `POST /api/orders` растёт в latency, кеш и replicas не помогают.
- **Причина:** все writes и весь объём на одном узле.
- **Куда смотреть:** shard key (`user_id`), co-location orders и items, cross-shard запросы, глобальные id, hot shard / hot key, resharding, consistent hashing; готовое решение Citus против routing в приложении.
- **Паттерны и trade-off:** horizontal partitioning по узлам. Масштаб записей против потери простых JOIN, транзакций и constraints между шардами.
- **Воспроизведение и метрика:** 2-4 контейнера Postgres по `cpus: 0.5`, write-нагрузка, routing в NestJS (Citus как дополнительный шаг). Ориентир: write TPS на 2 шардах ≥1.6× от одного; при добавлении шарда consistent hashing переносит долю ключей, а modulo почти все. **Это модель, общий диск ограничит результат.**
- **Обсуждение: выбор хранилища (SQL vs NoSQL), без лабы.**
  - Типы: **key-value** (чтение и запись по ключу), **document** (документ хранит всё об объекте), **wide-column** (колонки сгруппированы в column families) (✅ https://github.com/donnemartin/system-design-primer).
  - Когда это замена самостоятельному sharding PostgreSQL: access patterns известны заранее, запросы в основном по ключу, нужен рост по partitions средствами самой БД. Пример такой БД: DynamoDB (✅ https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-general-nosql-design.html , official).
  - Что теряется (на примере DynamoDB, не всех NoSQL): гибкие запросы (вне заложенных паттернов они могут быть дорогими и медленными, там же); `JOIN` (вместо них denormalization); большие транзакции (не больше 100 items) (✅ https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-relational-modeling.html , official).
  - Для нашего магазина: orders и склад остаются в PostgreSQL; кандидаты на key-value это корзина и сессии.
- **Интервью:** «Выберите shard key для orders. Что сломается?» и «SQL или NoSQL для этой задачи и почему?»
- **На работе:** крайняя мера после вертикального роста, кеша, replicas, partitioning. Большинству приложений не нужен.
- **Prerequisites:** 07, 10, 17, 19.
- **Ресурсы:** ✅ https://docs.citusdata.com/en/stable/sharding/data_modeling.html (official) · ✅ https://github.com/donnemartin/system-design-primer · ✅ https://nginx.org/en/docs/http/ngx_http_upstream_module.html (official; пример `hash ... consistent`)

# L4. Reliability и distributed systems

## 21. Timeouts, retries, circuit breaker, graceful degradation
- **Симптом:** внешний payment/recommendation сервис тормозит, и встаёт весь `checkout`, а затем и каталог.
- **Причина:** нет timeouts; retries без backoff множат нагрузку (retry storm).
- **Куда смотреть:** timeout на каждый remote call, capped exponential backoff + jitter, retry только идемпотентного и только на одном уровне, circuit breaker, fallback, bulkhead, load shedding.
- **Паттерны и trade-off:** fail fast. Ложные срабатывания и частичная функциональность.
- **Воспроизведение и метрика:** mock-сервис + Toxiproxy (latency 5 s, обрывы). p95 остальных endpoints остаётся у baseline; checkout отвечает контролируемой ошибкой <1 s.
- **Интервью:** «Зависимость стала отвечать 30 секунд. Что произойдёт с системой?»
- **На работе:** любой сетевой вызов. Breaker не нужен там, где нечего отдать взамен и вызов редкий: хватит timeout.
- **Prerequisites:** 01, 07.
- **Ресурсы:** ✅ https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter (Amazon Builders' Library) · ✅ https://github.com/nodeshift/opossum (official)

## 22. Transactional outbox и events
- **Симптом:** заказ есть в БД, а событие `order.created` не ушло (нет письма, склад не обновился), или наоборот.
- **Причина:** dual write: БД и broker/queue не атомарны.
- **Куда смотреть:** outbox table в той же транзакции, relay (polling с `FOR UPDATE SKIP LOCKED` или CDC), дедупликация у consumer, порядок событий.
- **Паттерны и trade-off:** transactional outbox + idempotent consumer. At-least-once, задержка, чистка outbox.
- **Воспроизведение и метрика:** убивать api между commit и publish (fault injection), 1000 заказов. Потерянных событий >0 → 0; дубли обрабатываются без эффекта.
- **Интервью:** «Как надёжно записать в БД и отправить сообщение?»
- **На работе:** интеграции между сервисами. Если всё в одной БД и потеря уведомления не критична, это лишнее.
- **Prerequisites:** 07, 13.
- **Ресурсы:** ✅ https://microservices.io/patterns/data/transactional-outbox.html · ✅ https://debezium.io/documentation/reference/transformations/outbox-event-router.html (official) · ✅ https://www.postgresql.org/docs/current/sql-select.html (official; `SKIP LOCKED` для queue-like таблиц)

## 23. Multi-step processes: saga и компенсации
- **Симптом:** платёж прошёл, резерв склада упал: деньги списаны, заказа нет.
- **Причина:** бизнес-операция охватывает несколько систем без общей транзакции.
- **Куда смотреть:** state machine заказа, compensating actions, orchestration vs choreography, timeouts резерва, reconciliation.
- **Паттерны и trade-off:** saga. Нет isolation и автоматического rollback; компенсации пишутся вручную.
- **Воспроизведение и метрика:** inventory и payment mock с 20% отказов и рестартами. «Зависшие» и несогласованные заказы >0 → 0 через заданное время.
- **Интервью:** «Оформление заказа через payment, inventory, delivery: как обеспечить согласованность?»
- **На работе:** внешние платежи и микросервисы. В монолите с одной БД обычная транзакция лучше.
- **Prerequisites:** 06, 21, 22.
- **Ресурсы:** ✅ https://microservices.io/patterns/data/saga.html · ✅ https://learn.microsoft.com/en-us/azure/architecture/patterns/saga (official, Microsoft; compensations, orchestration vs choreography, отсутствие isolation) · ✅ https://docs.nestjs.com/reliability/workflows (official; `@nestjs/workflows`: durable шаги и `compensate` в обратном порядке; репозиторий под MIT: ✅ https://github.com/nestjs/workflows)

## 24. Realtime: статус заказа (SSE / WebSocket)
- **Симптом:** страница заказа опрашивает `GET /api/orders/:id` каждую секунду; после перехода на push часть клиентов не получает событий при нескольких инстансах.
- **Причина:** polling тратит ресурсы; соединение живёт на одном инстансе, событие рождается на другом.
- **Куда смотреть:** polling / long polling / SSE / WebSocket; backplane (Redis pub/sub at-most-once или Streams); reconnect и досылка пропущенного; лимит SSE без HTTP/2.
- **Паттерны и trade-off:** pub/sub fan-out. Постоянные соединения усложняют scaling и deploy.
- **Воспроизведение и метрика:** 5k открытых клиентов, 3 инстанса. RPS опроса тысячи → ~0; доставка <1 s, после reconnect потерь нет.
- **Интервью:** «Как доставить обновления миллиону подключённых клиентов?» (чат, нотификации)
- **На работе:** чаты, статусы, dashboards. Если обновление раз в минуту, polling проще и достаточен.
- **Prerequisites:** 08, 22.
- **Ресурсы:** ✅ https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events · ✅ https://redis.io/docs/latest/develop/use-cases/pub-sub/ (official) · ✅ https://docs.nestjs.com/http/server-sent-events (official)

## 25. Observability 2: distributed tracing, SLO, alerts
- **Симптом:** заказ «иногда идёт 8 секунд», а путь api → queue → worker → payment по логам не собрать.
- **Причина:** нет сквозного trace context и целей по надёжности.
- **Куда смотреть:** OpenTelemetry traces, propagation через очередь, SLI/SLO, alerts по симптомам, sampling.
- **Паттерны и trade-off:** tracing + SLO. Стоимость хранения, sampling теряет редкие случаи.
- **Воспроизведение и метрика:** спрятать задержку в одном из шагов. Время поиска причины: «по логам долго» → виден виновный span; alert срабатывает при нарушении SLO.
- **Интервью:** «Как вы узнаете, что система деградирует, раньше пользователей?»
- **На работе:** несколько процессов/сервисов. Для одного монолита достаточно темы 01.
- **Prerequisites:** 01, 13, 22.
- **Ресурсы:** ✅ https://opentelemetry.io/docs/languages/js/getting-started/nodejs/ (official) · ✅ https://sre.google/sre-book/table-of-contents/ (главы 4 SLO, 6 Monitoring, 10 Alerting)

## 26. Failover, availability и consistency (CAP)
- **Симптом:** primary Postgres упал, весь сайт лежит, хотя replica есть.
- **Причина:** PostgreSQL сам не обнаруживает отказ и не переключает клиентов; старый primary может вернуться и дать split-brain.
- **Куда смотреть:** promote, RPO/RTO, sync vs async, fencing, переключение connection string / proxy, поведение при partition, что можно читать в degraded mode.
- **Паттерны и trade-off:** leader-follower failover. Sync replication: меньше потерь, выше latency и риск остановки записей.
- **Воспроизведение и метрика:** `docker kill` primary под нагрузкой, promote replica. RTO: ручные минуты → скрипт <60 s; посчитать потерянные подтверждённые заказы при async и sync.
- **Интервью:** «Что выберете при network partition для склада и для каталога?»
- **На работе:** требования по uptime. Самодельный auto-failover в production не писать: managed DB или готовый инструмент.
- **Prerequisites:** 17, 21.
- **Ресурсы:** ✅ https://www.postgresql.org/docs/current/warm-standby-failover.html (official) · ✅ https://github.com/donnemartin/system-design-primer

---

# Подготовка к интервью

## Классические задачи и что готовит к ним курс

Выбраны задачи, которые повторяются в четырёх открытых списках: [HI] ✅ https://www.hellointerview.com/learn/system-design/in-a-hurry/problem-breakdowns · [DG] ✅ https://www.designgurus.io/blog/system-design-interview-questions-to-crack-your-next-faang-interview · [ED] ✅ https://www.educative.io/blog/system-design-interview-questions · [GFG] ✅ https://www.geeksforgeeks.org/most-commonly-asked-system-design-interview-problems-questions/amp/

Это списки авторов подготовительных сайтов, а не статистика реальных интервью: частоту вопросов ни один из них цифрами не показывает. Колонки «темы» и «не покрывает» это оценка researcher.

| Задача | В списках | Темы курса | Чего курс НЕ даёт для этой задачи |
|---|---|---|---|
| URL shortener | HI, DG, ED, GFG | 02, 09, 14, 20 | генерация коротких уникальных ID, выбор redirect-кодов, аналитика кликов |
| News feed (Twitter / Facebook) | HI, DG, ED, GFG | 04, 09, 13, 16, 20 | fan-out on write vs on read, «проблема знаменитостей», ранжирование ленты |
| Chat (WhatsApp / Messenger) | HI, DG, ED, GFG | 24, 22, 20, 08 | порядок и подтверждения доставки сообщений, presence, offline-доставка, групповые чаты, E2E-шифрование |
| Rate limiter | HI, DG, ED, GFG | 14, 08, 21 | квоты между регионами, limiter как отдельный сервис |
| File storage (Dropbox / Drive) | HI, DG, ED, GFG | 11, 13, 07 | chunked и resumable upload, синхронизация устройств, дедупликация, конфликты версий, права доступа |
| Video streaming (YouTube / Netflix) | HI, DG, ED, GFG | 11, 13, 09 | transcoding, adaptive bitrate (HLS/DASH), настоящий многорегиональный CDN, рекомендации |
| Ride sharing (Uber) | HI, DG, ED, GFG | 06, 24, 23 | геоиндексы (geohash, quadtree), поток координат, matching водителей |
| Web crawler | HI, DG, ED, GFG | 13, 14, 07 | очередь URL с приоритетами, robots.txt и politeness, дедупликация контента, Bloom filter, DNS |
| Payment system | HI, DG, ED, GFG | 07, 06, 22, 23 | ledger (двойная запись), сверка с банком, PCI DSS, антифрод |
| Ticket booking (Ticketmaster) | HI, DG, GFG | 06, 07, 09, 14, 23 | временное удержание мест с истечением (в 23 только обзорно), виртуальная очередь на пиковых продажах |
| Notification system | HI, DG, GFG | 13, 22, 07, 14 | каналы push / SMS / email, настройки и шаблоны пользователя, приоритеты, fan-out на миллионы |
| Search autocomplete (typeahead) | DG, ED, GFG | 15, 09, 10 | trie и top-K по префиксам, сбор статистики запросов, бюджет latency на каждое нажатие |

Ещё один частый пункт во всех четырёх списках: distributed cache (ближе всего темы 09, 10, 20; курс не учит писать сам кеш: eviction, репликация узлов).

## Порядок ответа на интервью

По Hello Interview (✅ https://www.hellointerview.com/learn/system-design/in-a-hurry/delivery); время это их ориентир.

| Шаг | Время | Что делать |
|---|---|---|
| 1. Requirements | ~5 мин | функциональные и нефункциональные требования, по возможности с числами |
| Estimates | внутри 1 или по ходу | считать, только если результат влияет на решение; источник советует не делать расчёты ради расчётов |
| 2. Data model (core entities) | ~2 мин | основные сущности, первый черновик |
| 3. API | ~5 мин | контракт, по умолчанию REST |
| (Data flow, по необходимости) | ~5 мин | последовательность обработки для pipeline-задач |
| 4. High-level design | ~10-15 мин | компоненты и потоки данных |
| 5. Deep dives | ~10 мин | нефункциональные требования, edge cases, узкие места (здесь SQL vs NoSQL, sharding, cache) |

## Back-of-envelope: пример на нашем магазине

Все входные числа это **допущения для тренировки**, а не измерения. Арифметика проверена скриптом.

**Допущения:** 1M зарегистрированных users; DAU 10%; 30 запросов на активного пользователя в день; пик = 5 × среднее; 10% DAU делают заказ в день; 3 позиции в заказе; строка `orders` 200 B, `order_items` 100 B; индексы и накладные расходы удваивают объём.

| Что | Расчёт | Результат |
|---|---|---|
| DAU | 1M × 10% | 100k |
| Запросы в день | 100k × 30 | 3M |
| Средний RPS | 3M / 86 400 | ~35 |
| Пиковый RPS | 35 × 5 | ~175 |
| Заказы | 100k × 10% | 10k в день, ~0.12 в секунду в среднем (~0.6 в пике) |
| За год | 10k × 365 | 3.65M orders, ~11M order_items |
| Storage заказов за год | (3.65M × 200 B + 10.95M × 100 B) × 2 | ~3.7 GB (за 5 лет ~18 GB) |
| Users | 1M × 1 KB | ~1 GB |
| Картинки (object storage) | 100k products × 3 × 200 KB | ~60 GB |
| Cache каталога | 100k × 2 KB | ~200 MB весь каталог; горячие 20% ~40 MB (без накладных расходов Redis) |
| Исходящий трафик API в пике | 175 RPS × 20 KB | ~3.5 MB/s |

**Выводы, которые стоит произнести:** записей очень мало, sharding не нужен; весь каталог помещается в Redis; одной базы PostgreSQL хватает по объёму на годы; картинки держим вне БД. Seed профиля S (5M orders) соответствует примерно 1.4 года такой истории. Нагрузки 500 RPS в лабах это намеренный stress выше расчётного пика.

---

# Почему такой набор

- Все обязательные темы из задания есть. **Добавлены:** 01 (без baseline нельзя проверить остальное), 16 (scaling reads), 18 (нужна перед partitioning и на любой работе), 23 (multi-step processes), 24 (realtime), 26 (CAP/failover).
- **Объединено:** stateless + load balancing (08); files + CDN + HTTP caching (11); hot keys внутри 10 и 20; consistent hashing внутри 20; backpressure и load shedding внутри 13 и 21.
- Hello Interview выделяет patterns: realtime updates, contention, multi-step processes, scaling reads, scaling writes, large blobs, long-running tasks (✅ https://hellointerview.substack.com/p/the-7-must-know-patterns-for-system , ✅ https://hellointerview.com/learn/system-design/in-a-hurry/core-concepts). Они покрыты темами 24, 06, 23, 09/16/17, 20, 11, 13. System Design Primer (✅ первые 100k символов) даёт CDN, LB, replication, sharding, denormalization, cache, async, CAP.
- **Не вошло:** микросервисы и service discovery, NoSQL как отдельная лаба (есть только обсуждение выбора в теме 20), Kubernetes, multi-region, DNS, security/auth как отдельные темы. Кандидаты в L5.
- Поправка к примеру «база задыхается, индексы не помогают, нужны partitions»: partitioning решает не всякую такую ситуацию. Сначала понять, что именно упёрлось: чтения (09, 16, 17), записи (20) или размер/retention (19).

# Стек: NestJS или Express/Fastify

| Метрика | Express | NestJS | Fastify | Источник |
|---|---|---|---|---|
| Stack Overflow 2025, все | 19.9% | 6.7% | 2.9% | ✅ https://survey.stackoverflow.co/2025/technology |
| SO 2025, professional | 20.3% | 7.4% | 3.1% | там же |
| SO 2026, все (n=10 281) | 15.6% | 5.8% | 3.5% | ✅ https://survey.stackoverflow.co/2026/technology/data/web-framework |
| Вакансии, окно 90 дней 2026 | 1 266 («Express.js») | 2 710 | нет данных | ✅ https://getuhired.co/insights/tech/ |
| Indeed, US (разные даты снимков) | 2 203 | 362 | 569 | ✅ https://www.indeed.com/q-express.js-jobs.html , https://www.indeed.com/q-Nestjs-jobs.html , https://www.indeed.com/q-Fastify-jobs.html |
| npm weekly (без даты) | 205M | 24M | 25M | ✅ https://getcommit.dev/npm/express , https://getcommit.dev/npm/@nestjs%2Fcore , https://getcommit.dev/npm/fastify |

Данные противоречивы: Express лидирует по использованию и downloads (в том числе потому что это транзитивная зависимость, включая NestJS); по вакансиям getuhired и Indeed дают противоположную картину; другой источник показывает для `@nestjs/core` 10.2M на 2026-09-21 (✅ https://www.lurq.run/npm/@nestjs/core). Indeed-цифры ненадёжны (разные даты, нечёткое совпадение по «Express»). State of JS 2025 (✅ https://2025.stateofjs.com/en-US/libraries/back-end-frameworks/): по тексту Express остаётся лидером, NestJS растёт; проценты из страницы извлечь не удалось.

**Рекомендация:** NestJS на стандартном Express adapter: даёт структуру для растущего приложения и заметен в вакансиях, а база Express остаётся той же; но это не «самый популярный» Node framework.

# Next.js: есть ли свои уроки

Да, но одной темы (12) достаточно: server cache по умолчанию локален для инстанса, нужны shared cache handler и согласованная invalidation по тегам, общий encryption key для Server Actions, защита от version skew при rolling deploy, отключение buffering на proxy для streaming (✅ https://nextjs.org/docs/app/guides/self-hosting), плюс выбор static / cached / streaming в модели Cache Components (✅ https://nextjs.org/docs/app/getting-started/caching). По SO 2026 Next.js использует 20.6% респондентов.
