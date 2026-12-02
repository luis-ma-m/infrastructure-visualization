-- Durable process scheduling, jobs and leases. All schedules start disabled.
CREATE TABLE IF NOT EXISTS source_process_schedules (
  source_id text NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  process_type text NOT NULL CHECK (process_type IN ('CAPTURE')),
  enabled boolean NOT NULL DEFAULT false,
  interval_seconds integer NOT NULL CHECK (interval_seconds BETWEEN 60 AND 86400),
  next_run_at timestamptz NOT NULL DEFAULT now(),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  request_timeout_ms integer NOT NULL DEFAULT 60000 CHECK (request_timeout_ms BETWEEN 1000 AND 300000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, process_type)
);

CREATE TABLE IF NOT EXISTS source_process_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id text NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  process_type text NOT NULL CHECK (process_type IN ('CAPTURE','NORMALIZE')),
  raw_record_id uuid REFERENCES raw_records(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','FAILED','DEAD')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  locked_by text,
  locked_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  bytes_received bigint NOT NULL DEFAULT 0 CHECK (bytes_received >= 0),
  content_hash text,
  records_received integer NOT NULL DEFAULT 0 CHECK (records_received >= 0),
  records_accepted integer NOT NULL DEFAULT 0 CHECK (records_accepted >= 0),
  records_rejected integer NOT NULL DEFAULT 0 CHECK (records_rejected >= 0),
  duplicates integer NOT NULL DEFAULT 0 CHECK (duplicates >= 0),
  error_count integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  last_error text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((process_type = 'CAPTURE' AND raw_record_id IS NULL) OR (process_type = 'NORMALIZE' AND raw_record_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS source_process_jobs_pending_idx
  ON source_process_jobs (available_at, scheduled_for)
  WHERE status IN ('PENDING','PROCESSING');
CREATE INDEX IF NOT EXISTS source_process_jobs_source_idx
  ON source_process_jobs (source_id, process_type, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS source_process_jobs_normalize_raw_uidx
  ON source_process_jobs (source_id, raw_record_id)
  WHERE process_type = 'NORMALIZE' AND raw_record_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS source_process_leases (
  source_id text NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  process_type text NOT NULL CHECK (process_type IN ('CAPTURE','NORMALIZE')),
  locked_by text NOT NULL,
  locked_until timestamptz NOT NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  job_id uuid NOT NULL REFERENCES source_process_jobs(id) ON DELETE CASCADE,
  PRIMARY KEY (source_id, process_type)
);
CREATE INDEX IF NOT EXISTS source_process_leases_expiry_idx
  ON source_process_leases (locked_until);

INSERT INTO source_process_schedules (source_id, process_type, enabled, interval_seconds, max_attempts, request_timeout_ms)
VALUES
  ('dgt-srti', 'CAPTURE', false, 300, 5, 60000),
  ('dgt-cameras', 'CAPTURE', false, 3600, 5, 60000),
  ('dgt-ettraffic', 'CAPTURE', false, 3600, 5, 60000)
ON CONFLICT (source_id, process_type) DO NOTHING;
