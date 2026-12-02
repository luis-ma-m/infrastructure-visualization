# Road Intelligence observability

## Source status model

`GET /api/v1/observability/sources` returns one operational row per registered source. Statuses are mutually exclusive and derived in this priority order:

1. `DISABLED`: source-level `data_sources.enabled = false`. Disabled is not a failure.
2. `PROCESSING`: at least one source job or ingestion run is active.
3. `FAILED`: three or more consecutive terminal failures since the last successful execution.
4. `STALE`: last processed capture exceeds its source-specific freshness threshold.
5. `DEGRADED`: recent terminal failures or rejected records exist, but the source is not in a higher-priority state.
6. `HEALTHY`: a processed capture exists within its freshness threshold and no higher-priority condition applies.
7. `PENDING`: no processed capture exists yet and no higher-priority state applies.

Freshness is measured from the platform's raw capture `fetched_at` on the latest processed raw record. Provider event timestamps and `observed_at` are never used as ingestion freshness. The threshold is `max(2 × configured interval, 600 seconds)`; a 5-minute source therefore becomes stale after 10 minutes, while an hourly source becomes stale after 2 hours.

A successfully processed capture with zero accepted records is not a road-safety signal. It can be HEALTHY as an ingestion process while the map still has no matching records; coverage is not inferred.

## Metrics

The source API reports latest attempt, latest raw capture, latest processed capture, last error, consecutive failures, configured interval, pending/processing/failed jobs, average capture and normalization duration over 7 days, bytes and record counts over 24 hours, duplicates, errors and rejection rate.

`GET /api/v1/observability/runs` returns a paginated, filterable history of ingestion and worker jobs. It includes process type, start/end, status, duration, bytes, SHA-256, records received/accepted/rejected, duplicates, errors, attempts and raw record ID. It does not expose raw payload bytes or credentials.

## Alert state and deduplication

The worker evaluates these alert conditions:
- `REPEATED_FAILURES`: at least 3 consecutive terminal failures.
- `STALE_SOURCE`: latest processed capture exceeds the source-specific freshness threshold.
- `PROCESSING_STALLED`: a PROCESSING job has an expired lease.
- `HIGH_REJECTION_RATE`: at least 20 source records in 24 hours and a rejection rate of 20% or more.

`source_alert_states` deduplicates by source, alert type and stable fingerprint. Repeated detections update `last_seen_at` and `occurrences`; a condition that clears changes the alert to `RESOLVED`. A later recurrence reactivates the same alert state.

Alert notifications are deliberately not configured in this release. The API returns `notificationsConfigured: false`; no email, Slack or webhook messages are sent. `last_notified_at` is reserved for a future notifier.

## APIs

- `GET /api/v1/observability/sources?status=STALE&limit=50&offset=0`
- `GET /api/v1/observability/runs?sourceId=dgt-srti&processType=CAPTURE&status=FAILED&from=...&to=...`
- `GET /api/v1/observability/alerts?status=ACTIVE&sourceId=dgt-srti`

All endpoints have bounded pagination, no-store responses, and return HTTP 503 on database errors rather than an empty success response.

## UI

The Sources tab is now an observability panel with source health, freshness, volume, rejection rate, queue depth, recent errors, active alerts and the latest 20 executions. It refreshes every 30 seconds while open.

The panel never interprets a zero-record capture as evidence that roads are clear. It reports source-processing health separately from geographic coverage.

## Operations

The worker evaluates alert state in its existing polling cycle. Alert evaluation failures are logged and do not prevent capture or normalization jobs from running. Lease tokens, heartbeat, abandoned-job recovery, cancellation and retry backoff remain owned by the single existing worker.

Apply migration `0009_source_alert_states.sql` after migrations `0001`–`0008`. The worker must be running to refresh alert state. Manual ingestion runs are still visible through `ingestion_runs`; scheduled jobs are visible through `source_process_jobs`.

No source is enabled by this migration. All external notifications remain disabled until a notifier, destination and escalation policy are explicitly configured.
