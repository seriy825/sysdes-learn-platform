DC := docker compose
# The explicit project keeps test containers apart even when COMPOSE_PROJECT_NAME is set.
DC_TEST := docker compose -p shop-test -f docker-compose.test.yml
RUN := docker compose --progress quiet run --rm
PSQL := $(DC) exec -T db psql
TYPEORM := node node_modules/typeorm/cli.js

PROFILE ?= full
USER_ID ?= 1
LIMIT ?= 20
STATUS ?=
VUS ?= 5
DURATION ?= 60s
LAB ?= 02

MIGRATIONS := apps/api/src/migrations
LAB_DIR = $(wildcard labs/$(LAB)-*)
SOLUTIONS = $(wildcard $(LAB_DIR)/solution/*.ts)

.DEFAULT_GOAL := help
.PHONY: help up up-observability down destroy ps logs seed reset load top-queries reset-stats \
	explain psql migration migrate migrate-down check solution solution-revert test lint

help: ## Показать команды
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-18s %s\n", $$1, $$2}'

up: ## Собрать и запустить приложение
	$(DC) up -d --build --wait

up-observability: ## То же плюс Prometheus и Grafana
	$(DC) --profile observability up -d --build --wait

down: ## Остановить всё, данные сохранить
	$(DC) --profile '*' down

destroy: ## Остановить всё и удалить данные
	$(DC) --profile '*' down --volumes

ps: ## Состояние контейнеров
	$(DC) --profile '*' ps

logs: ## Логи API
	$(DC) logs -f --tail 50 api

seed: ## Заполнить пустую базу: PROFILE=full|small
	$(PSQL) -v profile=$(PROFILE) -v reset=0 -f /sql/seed.sql

reset: ## Удалить все строки и заполнить заново: PROFILE=full|small
	$(PSQL) -v profile=$(PROFILE) -v reset=1 -f /sql/seed.sql

load: ## Нагрузка k6: VUS=5 DURATION=60s
	@VUS=$(VUS) DURATION=$(DURATION) USERS=$$($(PSQL) -tAc 'SELECT coalesce(max(id), 1) FROM users') $(RUN) k6

top-queries: ## Топ SQL-запросов по суммарному времени
	@$(PSQL) -f /sql/top-queries.sql

reset-stats: ## Обнулить статистику для top-queries
	@$(PSQL) -qc 'SELECT pg_stat_statements_reset()' -o /dev/null

explain: ## Планы запросов /api/users/orders: USER_ID=1 LIMIT=20 STATUS=
	@$(RUN) tools node dist/cli/explain.js --user "$(USER_ID)" --limit "$(LIMIT)" --status "$(STATUS)"

psql: ## Консоль PostgreSQL
	@$(DC) exec db psql

migration: ## Создать файл миграции: NAME=AddSomething
	@echo "$(NAME)" | grep -Eq '^[A-Za-z][A-Za-z0-9]*$$' || { echo 'Укажите имя латиницей: make migration NAME=AddSomething'; exit 1; }
	@$(RUN) --no-deps --user "$$(id -u):$$(id -g)" -v "$(CURDIR)/$(MIGRATIONS):/migrations" \
		migrate $(TYPEORM) migration:create "/migrations/$(NAME)" >/dev/null
	@echo "Создан файл: $$(ls $(MIGRATIONS)/*-$(NAME).ts | tail -1)"

migrate: ## Применить миграции
	$(DC) --progress quiet build migrate
	@$(RUN) migrate

migrate-down: ## Откатить последнюю применённую миграцию
	@test "$$($(PSQL) -tAc 'SELECT count(*) FROM migrations')" -gt 1 \
		|| { echo 'Откатывать нечего: применена только начальная схема'; exit 1; }
	$(DC) --progress quiet build migrate
	@$(RUN) migrate $(TYPEORM) migration:revert -d dist/database/data-source.js

check: ## Проверить решение урока: LAB=02
	@$(RUN) tools node dist/cli/check-lab.js "$(LAB)"

solution: ## Спойлер! Применить готовое решение: LAB=02
	@test -n "$(SOLUTIONS)" || { echo 'Для этого урока готового решения нет'; exit 1; }
	cp $(SOLUTIONS) $(MIGRATIONS)/
	@$(MAKE) --no-print-directory migrate

solution-revert: ## Откатить готовое решение и убрать его файл: LAB=02
	@test -n "$(SOLUTIONS)" || { echo 'Для этого урока готового решения нет'; exit 1; }
	@for file in $(notdir $(SOLUTIONS)); do \
		test -f "$(MIGRATIONS)/$$file" || { echo 'Готовое решение не применено'; exit 1; }; \
		last=$$($(PSQL) -tAc 'SELECT timestamp FROM migrations ORDER BY id DESC LIMIT 1'); \
		test "$$last" = "$${file%%-*}" || { echo 'Последней применена другая миграция. Сначала откатите её: make migrate-down'; exit 1; }; \
	done
	@$(MAKE) --no-print-directory migrate-down
	rm $(addprefix $(MIGRATIONS)/,$(notdir $(SOLUTIONS)))

test: ## Интеграционные тесты на отдельной PostgreSQL
	@$(DC_TEST) build api-test && $(DC_TEST) run --rm api-test; status=$$?; $(DC_TEST) down --volumes; exit $$status

lint: ## Линтеры и проверка типов
	$(DC_TEST) build api-lint web-lint
	$(DC_TEST) run --rm --no-deps api-lint
	$(DC_TEST) run --rm --no-deps web-lint
