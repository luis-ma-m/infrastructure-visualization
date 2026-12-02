CREATE TABLE IF NOT EXISTS source_alert_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id text NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  alert_type text NOT NULL CHECK (alert_type IN ('REPEATED_FAILURES','STALE_SOURCE','PROCESSING_STALLED','HIGH_REJECTION_RATE')),
  fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RESOLVED')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_notified_at timestamptz,
  occurrences integer NOT NULL DEFAULT 1 CHECK (occurrences > 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, alert_type, fingerprint)
);

CREATE INDEX IF NOT EXISTS source_alert_states_active_idx
  ON source_alert_states (status, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS source_alert_states_source_idx
  ON source_alert_states (source_id, status, last_seen_at DESC);
