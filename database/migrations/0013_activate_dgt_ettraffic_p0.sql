-- P0 operational activation: enable DGT eTraffic incident acquisition.
-- The worker requires DATABASE_URL, API_BASE_URL, API_ALLOWED_HOSTS and INGESTION_API_TOKEN.
-- This migration enables capture scheduling; it does not start a worker process itself.
-- Review DGT terms before external redistribution or commercial display.
UPDATE data_sources
SET enabled = true,
    integration_status = 'DEGRADED',
    polling_interval_seconds = 300,
    updated_at = now()
WHERE id = 'dgt-ettraffic'
  AND selected_for_new_incidents = true;

UPDATE source_process_schedules
SET enabled = true,
    interval_seconds = 300,
    next_run_at = now(),
    max_attempts = 5,
    request_timeout_ms = 60000,
    updated_at = now()
WHERE source_id = 'dgt-ettraffic'
  AND process_type = 'CAPTURE';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM data_sources
    WHERE id = 'dgt-ettraffic' AND enabled = true
      AND selected_for_new_incidents = true
  ) THEN
    RAISE EXCEPTION 'DGT eTraffic source is missing or not selected; activation aborted';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM source_process_schedules
    WHERE source_id = 'dgt-ettraffic' AND process_type = 'CAPTURE' AND enabled = true
  ) THEN
    RAISE EXCEPTION 'DGT eTraffic capture schedule is missing; activation aborted';
  END IF;
END $$;
