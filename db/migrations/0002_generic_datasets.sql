-- 0002_generic_datasets.sql — dataset-agnostic serving tables.
-- Old NYC-specific tables stay in place during rollout (expand/contract).
-- Drop them in a later migration after the generic API and loads are verified.

CREATE TABLE IF NOT EXISTS meta.datasets (
  id          text PRIMARY KEY,
  title       text        NOT NULL,
  manifest    jsonb       NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS silver.records (
  dataset_id  text        NOT NULL REFERENCES meta.datasets (id) ON DELETE CASCADE,
  record_key  text        NOT NULL,
  occurred_at timestamptz NOT NULL,
  data        jsonb       NOT NULL,
  cleaned_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dataset_id, record_key)
);
CREATE INDEX IF NOT EXISTS records_dataset_time_idx ON silver.records (dataset_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS silver.rejects (
  id          bigserial   PRIMARY KEY,
  dataset_id  text        NOT NULL,
  batch_id    uuid        NOT NULL,
  record_key  text,
  reasons     text[]      NOT NULL,
  payload     jsonb       NOT NULL,
  rejected_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rejects_dataset_batch_idx ON silver.rejects (dataset_id, batch_id);
CREATE UNIQUE INDEX IF NOT EXISTS rejects_dedupe_idx
  ON silver.rejects (dataset_id, md5(payload::text), reasons);

CREATE TABLE IF NOT EXISTS gold.daily_counts (
  dataset_id   text NOT NULL,
  day          date NOT NULL,
  record_count int  NOT NULL,
  PRIMARY KEY (dataset_id, day)
);

CREATE TABLE IF NOT EXISTS gold.dimension_counts (
  dataset_id   text NOT NULL,
  dimension    text NOT NULL,
  value        text NOT NULL,
  record_count int  NOT NULL,
  PRIMARY KEY (dataset_id, dimension, value)
);

ALTER TABLE meta.pipeline_runs ADD COLUMN IF NOT EXISTS dataset_id text NOT NULL DEFAULT 'nyc311';
CREATE INDEX IF NOT EXISTS pipeline_runs_dataset_idx ON meta.pipeline_runs (dataset_id, started_at DESC);
