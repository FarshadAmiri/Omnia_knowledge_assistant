# NEXUS — Developer commands (use `bash Makefile <target>` or install make)
# On Windows without make: run the docker compose commands directly, or use Git Bash: `make <target>` via choco/brew.

COMPOSE = docker compose

.PHONY: help up down build logs ps seed restart

help:
	@echo "NEXUS targets:"
	@echo "  up          - build and start all services (core stack)"
	@echo "  up-obs      - start core + observability (langfuse, prometheus, grafana)"
	@echo "  down        - stop everything"
	@echo "  build       - (re)build images"
	@echo "  logs        - follow logs"
	@echo "  ps          - service status"
	@echo "  seed        - seed demo data (admin, org, KB, assistant, docs)"

up:
	$(COMPOSE) up -d --build
	@echo "NEXUS is starting. Frontend: http://localhost  |  API docs: http://localhost/api/docs"

up-obs:
	$(COMPOSE) --profile observability up -d --build
	@echo "Grafana: http://localhost:3001 (admin) | Langfuse: http://localhost:3100 | Prometheus: http://localhost:9090"

down:
	$(COMPOSE) --profile observability down

build:
	$(COMPOSE) build

logs:
	$(COMPOSE) logs -f --tail=100

ps:
	$(COMPOSE) ps

seed:
	MSYS_NO_PATHCONV=1 $(COMPOSE) exec -T --workdir /app/service api python -m scripts.seed

restart:
	$(COMPOSE) down && $(COMPOSE) up -d --build
