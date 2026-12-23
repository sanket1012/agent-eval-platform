#!/bin/sh
# Run the worker test-suite inside the worker image (same Python/Hermes as production), with tasks and skills mounted.
# Skills go under /opt/private (root-only) exactly as in docker-compose.yml: a world-readable mount would trip the isolation probe.
# usage: scripts/test-worker.sh [pytest args]     e.g. scripts/test-worker.sh tests/test_tasks.py -q
cd "$(dirname "$0")/.."
exec docker compose run --rm --no-deps -T \
  -v "$PWD/worker/evalworker:/app/evalworker:ro" -v "$PWD/worker/tests:/app/tests:ro" \
  -v "$PWD/tasks:/tasks:ro" -v "$PWD/skills:/opt/private/skills-src:ro" -e TASKS_DIR=/tasks -e SKILLS_SRC=/opt/private/skills-src \
  -e PYTHONDONTWRITEBYTECODE=1 --entrypoint /opt/hermes/.venv/bin/python worker -m pytest -p no:cacheprovider "${@:-tests -q}"
