-- Make the browser-backed DGT eTraffic JSON endpoint the primary traffic-event source.
-- The RDF/SRTI connector remains in the codebase only for historical capture replay;
-- it must not be scheduled or treated as the active source of new incidents.

UPDATE data_sources
SET enabled = false,
    updated_at = now()
WHERE id = 'dgt-srti';

UPDATE data_sources
SET enabled = true,
    updated_at = now()
WHERE id = 'dgt-ettraffic';

UPDATE source_process_schedules
SET enabled = false,
    updated_at = now()
WHERE source_id = 'dgt-srti'
  AND process_type = 'CAPTURE';

INSERT INTO source_process_schedules
  (source_id, process_type, enabled, interval_seconds, max_attempts, request_timeout_ms)
VALUES
  ('dgt-ettraffic', 'CAPTURE', true, 300, 5, 60000)
ON CONFLICT (source_id, process_type)
DO UPDATE SET
  enabled = true,
  interval_seconds = 300,
  max_attempts = 5,
  request_timeout_ms = 60000,
  next_run_at = now(),
  updated_at = now();
