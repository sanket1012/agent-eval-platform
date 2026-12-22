#!/bin/sh
# Queue tests against Postgres. Creates and drops its own throwaway database (never touches the dev data). Needs `docker compose up -d postgres`.
cd "$(dirname "$0")/.."
exec docker compose run --rm --no-deps -T \
  -v "$PWD/worker/evalworker:/app/evalworker:ro" -v "$PWD/worker/tests:/app/tests:ro" -v "$PWD/db/migrations:/migrations:ro" \
  -e DATABASE_URL=postgresql://evals:evals@postgres:5432/evals -e MIGRATIONS_DIR=/migrations -e PYTHONDONTWRITEBYTECODE=1 \
  --entrypoint /opt/hermes/.venv/bin/python worker -m pytest -p no:cacheprovider tests/test_db.py -q "$@"
