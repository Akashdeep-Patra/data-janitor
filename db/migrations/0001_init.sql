-- 0001_init.sql — initial schema for the Data Janitor proof
--
-- Neon (1 GB free) holds the serving layer:
--   silver.service_requests = recent window of clean rows (details + upserts)
--   gold.*                  = full-history aggregates, built incrementally
--   silver.rejected_rows    = quarantine with reasons
--   meta.*                  = run log, ingest checkpoint, migrations
-- The full raw/clean history stays in the DuckDB batch engine.

CREATE SCHEMA IF NOT EXISTS silver;
CREATE SCHEMA IF NOT EXISTS gold;
CREATE SCHEMA IF NOT EXISTS meta;

CREATE TABLE IF NOT EXISTS silver.service_requests (
  unique_key  bigint PRIMARY KEY,
  created_at  timestamptz NOT NULL,
  closed_at   timestamptz,
  agency      text,
  agency_name text,
  problem     text        NOT NULL,
  descriptor  text,
  status      text,
  borough     text,
  zip         text,
  latitude    double precision,
  longitude   double precision,
  cleaned_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_requests_created_idx ON silver.service_requests (created_at);
CREATE INDEX IF NOT EXISTS service_requests_problem_idx ON silver.service_requests (problem);
CREATE INDEX IF NOT EXISTS service_requests_agency_idx ON silver.service_requests (agency);

CREATE TABLE IF NOT EXISTS silver.rejected_rows (
  id            bigserial PRIMARY KEY,
  batch_id      uuid        NOT NULL,
  unique_key    text,
  reasons       text[]      NOT NULL,
  payload       jsonb       NOT NULL,
  rejected_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rejected_rows_batch_idx ON silver.rejected_rows (batch_id);
CREATE UNIQUE INDEX IF NOT EXISTS rejected_rows_dedupe_idx
  ON silver.rejected_rows (md5(payload::text), reasons);

CREATE TABLE IF NOT EXISTS silver.agencies (
  code text PRIMARY KEY,
  name text
);

CREATE TABLE IF NOT EXISTS silver.problems (
  name text PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS gold.daily_requests (
  day           date NOT NULL,
  agency        text NOT NULL,
  problem       text NOT NULL,
  request_count int  NOT NULL,
  PRIMARY KEY (day, agency, problem)
);

CREATE TABLE IF NOT EXISTS gold.daily_totals (
  day           date PRIMARY KEY,
  request_count int  NOT NULL
);

CREATE TABLE IF NOT EXISTS gold.borough_requests (
  borough       text PRIMARY KEY,
  request_count int  NOT NULL
);

CREATE TABLE IF NOT EXISTS gold.problem_totals (
  problem       text PRIMARY KEY,
  request_count int  NOT NULL
);

CREATE TABLE IF NOT EXISTS meta.pipeline_runs (
  batch_id           uuid PRIMARY KEY,
  source             text        NOT NULL,
  source_url         text,
  mode               text        NOT NULL DEFAULT 'incremental',
  status             text        NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  started_at         timestamptz NOT NULL,
  finished_at        timestamptz,
  rows_extracted     int         NOT NULL DEFAULT 0,
  rows_accepted      int         NOT NULL DEFAULT 0,
  rows_rejected      int         NOT NULL DEFAULT 0,
  duplicates_removed int         NOT NULL DEFAULT 0,
  notes              text
);
CREATE INDEX IF NOT EXISTS pipeline_runs_started_idx ON meta.pipeline_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS meta.ingest_state (
  source          text PRIMARY KEY,
  backfill_row_id text,
  backfill_done   boolean     NOT NULL DEFAULT false,
  watermark       text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meta.schema_migrations (
  name       text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
