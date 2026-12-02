-- Strengthen capture request idempotency and per-attempt lease ownership.
ALTER TABLE source_process_jobs
  ADD COLUMN IF NOT EXISTS lease_token uuid;

ALTER TABLE source_process_leases
  ADD COLUMN IF NOT EXISTS lease_token uuid;

UPDATE source_process_leases
SET lease_token = gen_random_uuid()
WHERE lease_token IS NULL;

ALTER TABLE source_process_leases
  ALTER COLUMN lease_token SET NOT NULL;

CREATE TABLE IF NOT EXISTS source_capture_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id text NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'RUNNING'
    CHECK (status IN ('RUNNING','SUCCEEDED','FAILED')),
  owner_token uuid NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  ingestion_run_id uuid REFERENCES ingestion_runs(id) ON DELETE RESTRICT,
  raw_record_id uuid REFERENCES raw_records(id) ON DELETE RESTRICT,
  response jsonb,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, idempotency_key),
  CHECK (
    (status = 'SUCCEEDED' AND raw_record_id IS NOT NULL AND response IS NOT NULL)
    OR status <> 'SUCCEEDED'
  )
);

CREATE INDEX IF NOT EXISTS source_capture_requests_status_idx
  ON source_capture_requests (status, lease_expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS source_capture_requests_raw_record_uidx
  ON source_capture_requests (raw_record_id)
  WHERE raw_record_id IS NOT NULL;


DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'source_process_jobs_source_raw_same_source_fkey'
  ) THEN
    ALTER TABLE source_process_jobs
      ADD CONSTRAINT source_process_jobs_source_raw_same_source_fkey
      FOREIGN KEY (source_id, raw_record_id)
      REFERENCES raw_records (source_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'source_capture_requests_source_raw_same_source_fkey'
  ) THEN
    ALTER TABLE source_capture_requests
      ADD CONSTRAINT source_capture_requests_source_raw_same_source_fkey
      FOREIGN KEY (source_id, raw_record_id)
      REFERENCES raw_records (source_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;
