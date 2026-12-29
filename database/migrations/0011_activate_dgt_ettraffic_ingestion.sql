-- P0: activate DGT eTraffic as the canonical source for new traffic incidents.
-- This enables internal acquisition and normalization only. It does not grant
-- redistribution rights; keep redistribution_allowed unchanged until DGT terms
-- have been reviewed independently.
UPDATE data_sources
SET selected_for_new_incidents = true,
    enabled = true,
    integration_status = 'DEGRADED',
    last_error_at = NULL,
    last_error_message = NULL,
    updated_at = now()
WHERE id = 'dgt-ettraffic';

-- Start immediately, then poll every five minutes. The worker requires BOTH
-- this schedule and the data source to be enabled before it enqueues captures.
INSERT INTO source_process_schedules
  (source_id, process_type, enabled, interval_seconds, next_run_at, max_attempts, request_timeout_ms)
VALUES
  ('dgt-ettraffic', 'CAPTURE', true, 300, now(), 5, 60000)
ON CONFLICT (source_id, process_type)
DO UPDATE SET
  enabled = true,
  interval_seconds = 300,
  next_run_at = now(),
  max_attempts = 5,
  request_timeout_ms = 60000,
  updated_at = now();

-- SRTI remains disabled: its last known provider response was HTTP 502.
UPDATE data_sources
SET selected_for_new_incidents = false,
    enabled = false,
    updated_at = now()
WHERE id = 'dgt-srti';

UPDATE source_process_schedules
SET enabled = false,
    updated_at = now()
WHERE source_id = 'dgt-srti'
  AND process_type = 'CAPTURE';
