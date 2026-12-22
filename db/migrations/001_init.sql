-- Single source of truth for the schema. Applied by Postgres on first boot (docker-entrypoint-initdb.d).
-- Tasks and configs are stored as immutable, content-hashed versions so any past trial can be reproduced.

CREATE TABLE task_versions (
  hash        text PRIMARY KEY,                -- sha256(canonical spec)[:16]
  task_id     text NOT NULL,
  spec        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_versions_task_id_idx ON task_versions (task_id);

CREATE TABLE config_versions (
  hash        text PRIMARY KEY,
  name        text NOT NULL,
  version     int  NOT NULL,
  spec        jsonb NOT NULL,                  -- harness x model x settings
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);

CREATE TABLE experiments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  hypothesis  text,
  n_trials    int  NOT NULL CHECK (n_trials > 0),
  cancelled   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE experiment_configs (
  experiment_id uuid NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  config_hash   text NOT NULL REFERENCES config_versions(hash),
  label         text NOT NULL,
  PRIMARY KEY (experiment_id, config_hash)
);

CREATE TABLE trials (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id    uuid NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  task_hash        text NOT NULL REFERENCES task_versions(hash),
  task_id          text NOT NULL,
  config_hash      text NOT NULL REFERENCES config_versions(hash),
  trial_index      int  NOT NULL,

  -- queue state
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','error','cancelled')),
  attempts         int  NOT NULL DEFAULT 0,
  max_attempts     int  NOT NULL DEFAULT 3,
  available_at     timestamptz NOT NULL DEFAULT now(),   -- retry backoff
  lease_expires_at timestamptz,
  worker_id        text,
  attempt_log      jsonb NOT NULL DEFAULT '[]'::jsonb,   -- one entry per failed attempt

  -- result. 'done' = the agent ran and was scored (a failing agent is still 'done').
  -- 'error' = infrastructure never let the agent finish; excluded from scoring.
  outcome          text CHECK (outcome IN ('completed','step_limit','token_budget','timeout','agent_error')),
  error_class      text,
  error_message    text,
  score            double precision,
  passed           boolean,
  grader_results   jsonb,
  usage            jsonb,              -- input/output tokens, api_calls, steps, cost_usd, latency_s
  started_at       timestamptz,
  finished_at      timestamptz,

  UNIQUE (experiment_id, task_hash, config_hash, trial_index)
);
CREATE INDEX trials_claim_idx ON trials (status, available_at);
CREATE INDEX trials_experiment_idx ON trials (experiment_id);

CREATE TABLE trial_traces (
  trial_id     uuid PRIMARY KEY REFERENCES trials(id) ON DELETE CASCADE,
  events       jsonb NOT NULL,         -- normalized, harness-independent timeline
  messages     jsonb,                  -- raw messages as the harness produced them
  harness_meta jsonb
);

-- Workers announce what they can run, so the API can validate configs without hard-coding harness names.
CREATE TABLE worker_registry (
  kind     text NOT NULL CHECK (kind IN ('harness')),
  name     text NOT NULL,
  seen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, name)
);
