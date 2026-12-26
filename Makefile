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
$(error Name the lesson: make $(firstword $(GOALS)) LAB=02. List of lessons: make labs)
endif
ifeq ($(wildcard $(DIR)/compose.yml),)
$(error There is no lesson $(LAB). List of lessons: make labs)
endif
ifeq ($(LAB),01)
ifneq ($(filter check solution% verify-lab,$(GOALS)),)
$(error Lesson 01 is about measuring, it has no check and no solution. labs/01-baseline/README.md says when it is done)
endif
$(info Lesson 01 uses the app of lesson 02)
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
	lint new-lab format solution-patch verify-lab own-project note-owner

help: ## Show the commands
	@echo 'make <command> LAB=NN. For the healthy app LAB=base. Inside a lesson folder LAB is not needed.'
	@grep -E '^[a-z-]+:.*## ' "$(ROOT)/Makefile" | awk -F ':.*## ' '{printf "  %-18s %s\n", $$1, $$2}'

# Refuse to touch a project that was started from another folder, for example another clone.
up up-observability down destroy seed reset start load reset-stats explain psql migration migrate \
	migrate-down check solution solution-revert: own-project
own-project:
	@$(SCRIPT)/owner.sh require

# These only read, so they work and say whose project it is.
ps logs top-queries: note-owner
note-owner:
	@$(SCRIPT)/owner.sh note

labs: ## Lessons, and what is running now
	@"$(ROOT)"/scripts/labs.sh

up: ## Build, apply migrations and start
	@$(SCRIPT)/up.sh

up-observability: ## The same plus Prometheus and Grafana
	@$(SCRIPT)/up.sh --profile observability

down: ## Stop everything, keep the data
	@$(COMPOSE) --profile '*' down

destroy: ## Stop everything and delete the data
	@$(COMPOSE) --profile '*' down --volumes

ps: ## State of the containers
	@$(COMPOSE) --profile '*' ps --all

logs: ## API logs
	@$(COMPOSE) logs -f --tail 50 api

seed: ## Fill an empty database. The lesson sets the profile, or PROFILE=small|medium|full
	@$(PSQL) $(if $(PROFILE),-v profile=$(PROFILE)) -f /sql/seed.sql

reset: ## Delete all rows and fill again. The schema stays
	@$(PSQL) $(if $(PROFILE),-v profile=$(PROFILE)) -v reset=1 -f /sql/seed.sql

start: ## Return to the start of the lesson: original schema and data
	@$(SCRIPT)/start.sh $(PROFILE)

load: ## k6 load: VUS=5 DURATION=60s
	@$(SCRIPT)/load.sh "$(VUS)" "$(DURATION)"

top-queries: ## Top SQL queries by total time
	@$(PSQL) -f /sql/top-queries.sql

reset-stats: ## Clear the statistics for top-queries
	@$(PSQL) -qc 'SELECT pg_stat_statements_reset()' -o /dev/null

explain: ## Query plans of /api/users/orders: USER_ID=1 LIMIT=20 STATUS=
	@$(RUN) tools node dist/cli/explain.js --user "$(USER_ID)" --limit "$(LIMIT)" --status "$(STATUS)"

psql: ## PostgreSQL console
	@$(COMPOSE) exec db psql

migration: ## Create a migration file: NAME=AddSomething
	@echo "$(NAME)" | grep -Eq '^[A-Za-z][A-Za-z0-9]*$$' || { echo 'Give a name of latin letters and digits: make migration NAME=AddSomething'; exit 1; }
	@$(RUN) --user "$$(id -u):$$(id -g)" -v "$(DIR)/api/src/migrations:/migrations" \
		tools node node_modules/typeorm/cli.js migration:create "/migrations/$(NAME)" >/dev/null
	@$(IN_LAB) echo "Created $$(ls api/src/migrations/*-$(NAME).ts | tail -1)"

migrate: ## Apply migrations
	@$(RUN) migrate

migrate-down: ## Revert the last applied migration
	@$(RUN) tools node dist/cli/migrate-down.js

check: ## Check your solution of the lesson
	@$(SCRIPT)/check.sh

solution: ## Spoiler! Apply the ready solution
	@$(SCRIPT)/solution.sh apply

solution-revert: ## Revert the ready solution
	@$(SCRIPT)/solution.sh revert

test: ## Integration tests on a separate database
	@$(IN_LAB) $(COMPOSE_TEST)-test run --rm --build api-test; status=$$?; \
		$(COMPOSE_TEST)-test down --volumes --rmi local; exit $$status

lint: ## Linters and type checks
	@$(IN_LAB) status=0; \
		for service in $$($(COMPOSE_TEST)-lint config --services | grep -- '-lint$$'); do \
			$(COMPOSE_TEST)-lint run --rm --build --no-deps "$$service" || status=1; \
		done; $(COMPOSE_TEST)-lint down --rmi local; exit $$status

new-lab: ## Authors: new lesson, LAB=NN SLUG=name, FROM=NN if it continues another one
	@"$(ROOT)"/scripts/new-lab.sh "$(LAB)" "$(SLUG)" "$(FROM)"

format: ## Authors: format the API code
	@$(IN_LAB) $(COMPOSE_TEST)-lint run --rm --build --no-deps --user "$$(id -u):$$(id -g)" \
		-v "$(DIR)/api/src:/app/src" -v "$(DIR)/api/test:/app/test" api-lint \
		sh -c 'node_modules/.bin/eslint --fix src test; node_modules/.bin/prettier --write src test'; \
		status=$$?; $(COMPOSE_TEST)-lint down --rmi local; exit $$status

solution-patch: ## Authors: save the uncommitted changes of the lesson as its solution
	@$(SCRIPT)/solution.sh save

verify-lab: ## Authors: check fails at the start, passes with the solution, the revert restores everything
	@$(SCRIPT)/verify-lab.sh $(PROFILE)
