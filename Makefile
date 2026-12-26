# Usage: make <command> LAB=NN. Inside a lesson folder or base LAB is not needed.
ROOT := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))
MAKEFLAGS += --no-print-directory

ifneq ($(filter $(ROOT)/labs/%,$(CURDIR)),)
LAB ?= $(firstword $(subst -, ,$(notdir $(CURDIR))))
endif
ifeq ($(CURDIR),$(ROOT)/base)
LAB ?= base
endif

# Lesson 01 has no stack of its own and works on the one of lesson 02.
STACK := $(if $(filter 01,$(LAB)),02,$(LAB))
DIR := $(if $(filter base,$(STACK)),$(ROOT)/base,$(if $(STACK),$(firstword $(wildcard $(ROOT)/labs/$(STACK)-*))))
GOALS := $(or $(MAKECMDGOALS),help)

ifneq ($(filter-out help labs new-lab,$(GOALS)),)
ifeq ($(LAB),)
$(error Укажите урок: make $(firstword $(GOALS)) LAB=02. Список уроков: make labs)
endif
ifeq ($(wildcard $(DIR)/compose.yml),)
$(error Урока $(LAB) нет. Список уроков: make labs)
endif
ifeq ($(LAB),01)
ifneq ($(filter check solution% verify-lab,$(GOALS)),)
$(error Урок 01 про измерение, проверки и готового решения у него нет. Критерий «готово» в labs/01-baseline/README.md)
endif
$(info Урок 01 использует приложение урока 02)
endif
endif

IN_LAB := cd "$(DIR)" &&
COMPOSE := $(IN_LAB) docker compose
RUN := $(COMPOSE) --progress quiet run --rm
PSQL := $(COMPOSE) exec -T db psql
SCRIPT := $(IN_LAB) LAB="$(STACK)" "$(ROOT)"/scripts
# Named after the folder, so that lessons and clones can test at the same time.
COMPOSE_TEST := docker compose -f compose.test.yml -p sysdes-test-$$(pwd | cksum | cut -d ' ' -f 1)

PROFILE ?=
USER_ID ?= 1
LIMIT ?= 20
STATUS ?=
VUS ?= 5
DURATION ?= 60s

.DEFAULT_GOAL := help
.PHONY: help labs up up-observability down destroy ps logs seed reset start load top-queries \
	reset-stats explain psql migration migrate migrate-down check solution solution-revert test \
	lint new-lab format solution-patch verify-lab

help: ## Показать команды
	@echo 'make <команда> LAB=NN. Для здорового приложения LAB=base. Внутри папки урока LAB не нужен.'
	@grep -E '^[a-z-]+:.*## ' "$(ROOT)/Makefile" | awk -F ':.*## ' '{printf "  %-18s %s\n", $$1, $$2}'

labs: ## Уроки и что сейчас запущено
	@"$(ROOT)"/scripts/labs.sh

up: ## Собрать, применить миграции и запустить
	@$(SCRIPT)/up.sh

up-observability: ## То же плюс Prometheus и Grafana
	@$(SCRIPT)/up.sh --profile observability

down: ## Остановить всё, данные сохранить
	@$(COMPOSE) --profile '*' down

destroy: ## Остановить всё и удалить данные
	@$(COMPOSE) --profile '*' down --volumes

ps: ## Состояние контейнеров
	@$(COMPOSE) --profile '*' ps

logs: ## Логи API
	@$(COMPOSE) logs -f --tail 50 api

seed: ## Заполнить пустую базу. Профиль задаёт урок или PROFILE=small|medium|full
	@$(PSQL) $(if $(PROFILE),-v profile=$(PROFILE)) -f /sql/seed.sql

reset: ## Удалить все строки и заполнить заново. Схема не меняется
	@$(PSQL) $(if $(PROFILE),-v profile=$(PROFILE)) -v reset=1 -f /sql/seed.sql

start: ## Вернуться к началу урока: исходная схема и данные
	@$(SCRIPT)/start.sh $(PROFILE)

load: ## Нагрузка k6: VUS=5 DURATION=60s
	@$(SCRIPT)/load.sh "$(VUS)" "$(DURATION)"

top-queries: ## Топ SQL-запросов по суммарному времени
	@$(PSQL) -f /sql/top-queries.sql

reset-stats: ## Обнулить статистику для top-queries
	@$(PSQL) -qc 'SELECT pg_stat_statements_reset()' -o /dev/null

explain: ## Планы запросов /api/users/orders: USER_ID=1 LIMIT=20 STATUS=
	@$(RUN) tools node dist/cli/explain.js --user "$(USER_ID)" --limit "$(LIMIT)" --status "$(STATUS)"

psql: ## Консоль PostgreSQL
	@$(COMPOSE) exec db psql

migration: ## Создать файл миграции: NAME=AddSomething
	@echo "$(NAME)" | grep -Eq '^[A-Za-z][A-Za-z0-9]*$$' || { echo 'Укажите имя латиницей: make migration NAME=AddSomething'; exit 1; }
	@$(RUN) --user "$$(id -u):$$(id -g)" -v "$(DIR)/api/src/migrations:/migrations" \
		tools node node_modules/typeorm/cli.js migration:create "/migrations/$(NAME)" >/dev/null
	@$(IN_LAB) echo "Создан файл: $$(ls api/src/migrations/*-$(NAME).ts | tail -1)"

migrate: ## Применить миграции
	@$(RUN) migrate

migrate-down: ## Откатить последнюю применённую миграцию
	@$(RUN) tools node dist/cli/migrate-down.js

check: ## Проверить решение урока
	@$(SCRIPT)/check.sh

solution: ## Спойлер! Применить готовое решение
	@$(SCRIPT)/solution.sh apply

solution-revert: ## Откатить готовое решение
	@$(SCRIPT)/solution.sh revert

test: ## Интеграционные тесты на отдельной базе
	@$(IN_LAB) $(COMPOSE_TEST)-test run --rm --build api-test; status=$$?; \
		$(COMPOSE_TEST)-test down --volumes --rmi local; exit $$status

lint: ## Линтеры и проверка типов
	@$(IN_LAB) status=0; \
		for service in $$($(COMPOSE_TEST)-lint config --services | grep -- '-lint$$'); do \
			$(COMPOSE_TEST)-lint run --rm --build --no-deps "$$service" || status=1; \
		done; $(COMPOSE_TEST)-lint down --rmi local; exit $$status

new-lab: ## Автору: новый урок, LAB=NN SLUG=name, FROM=NN если он продолжает другой
	@"$(ROOT)"/scripts/new-lab.sh "$(LAB)" "$(SLUG)" "$(FROM)"

format: ## Автору: отформатировать код API
	@$(IN_LAB) $(COMPOSE_TEST)-lint run --rm --build --no-deps --user "$$(id -u):$$(id -g)" \
		-v "$(DIR)/api/src:/app/src" -v "$(DIR)/api/test:/app/test" api-lint \
		sh -c 'node_modules/.bin/eslint --fix src test; node_modules/.bin/prettier --write src test'; \
		status=$$?; $(COMPOSE_TEST)-lint down --rmi local; exit $$status

solution-patch: ## Автору: сохранить незакоммиченные правки урока как готовое решение
	@$(SCRIPT)/solution.sh save

verify-lab: ## Автору: check падает в начале, проходит с решением, откат возвращает всё
	@$(SCRIPT)/verify-lab.sh $(PROFILE)
