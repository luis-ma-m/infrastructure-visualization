-- Select DGT eTraffic as the canonical source for future traffic incidents.
-- Selection is metadata only: source acquisition and its schedule stay disabled
-- until an operator explicitly enables both through an operational change.
ALTER TABLE data_sources
  ADD COLUMN IF NOT EXISTS selected_for_new_incidents boolean NOT NULL DEFAULT false;

UPDATE data_sources
SET selected_for_new_incidents = false,
    enabled = false,
    updated_at = now()
WHERE id = 'dgt-srti';

UPDATE data_sources
SET selected_for_new_incidents = true,
    enabled = false,
    integration_status = 'PLANNED',
    updated_at = now()
WHERE id = 'dgt-ettraffic';

-- Prevent future RDF/SRTI acquisition. Historical raw captures and parser remain.
UPDATE source_process_schedules
SET enabled = false,
    updated_at = now()
WHERE source_id = 'dgt-srti'
  AND process_type = 'CAPTURE';

-- Keep an explicit eTraffic schedule definition, but do not activate it.
-- No next_run_at reset: the worker ignores this row while enabled=false.
INSERT INTO source_process_schedules
  (source_id, process_type, enabled, interval_seconds, max_attempts, request_timeout_ms)
VALUES
  ('dgt-ettraffic', 'CAPTURE', false, 300, 5, 60000)
ON CONFLICT (source_id, process_type)
DO UPDATE SET
  enabled = false,
  interval_seconds = 300,
  max_attempts = 5,
  request_timeout_ms = 60000,
  updated_at = now();
