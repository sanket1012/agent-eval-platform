#!/bin/sh
# Re-export the experiment results from the running database into db/migrations/003_sample_results.sql.gz.
# On the FIRST start of an empty database volume, Postgres loads that file after the schema, so a fresh `docker compose up`
# already shows these experiments (with full traces). It is gzipped on purpose: the API and worker tests apply every
# `*.sql` file in db/migrations to a throwaway database, and they must not load result data.
# To start with an empty database instead: delete the file (or `docker compose down -v` after removing it).
# usage: scripts/export-results.sh        (needs the stack running: docker compose up -d)
set -e
cd "$(dirname "$0")/.."
docker compose exec -T postgres pg_dump -U evals -d evals --data-only --no-owner --no-privileges \
  -t task_versions -t config_versions -t experiments -t experiment_configs -t trials -t trial_traces -t experiments_seq_seq \
  | gzip -9 > db/migrations/003_sample_results.sql.gz
ls -lh db/migrations/003_sample_results.sql.gz
