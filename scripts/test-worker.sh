#!/bin/sh
# Run the worker test-suite inside the worker image (same Python/Hermes as production), with tasks and skills mounted.
# usage: scripts/test-worker.sh [pytest args]     e.g. scripts/test-worker.sh tests/test_tasks.py -q
cd "$(dirname "$0")/.."
exec docker compose run --rm --no-deps -T \
  -v "$PWD/worker/evalworker:/app/evalworker:ro" -v "$PWD/worker/tests:/app/tests:ro" \
  -v "$PWD/tasks:/tasks:ro" -v "$PWD/skills:/skills-src:ro" -e TASKS_DIR=/tasks -e SKILLS_SRC=/skills-src \
  -e PYTHONDONTWRITEBYTECODE=1 --entrypoint /opt/hermes/.venv/bin/python worker -m pytest -p no:cacheprovider "${@:-tests -q}"
