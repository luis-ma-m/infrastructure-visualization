# Production ingestion recovery runbook

This runbook covers the production recovery path for the GitHub + Neon deployment:
- `GET /api/v1/cameras` previously failed with PostgreSQL SQLSTATE `42703` (undefined column).
- The durable ingestion worker is not a Vercel Function. It runs as a bounded GitHub Actions job and persists its queue, leases and results in Neon.
- Source schedules and source enablement remain deliberately disabled until an operator approves activation.

## 1. Repair and verify the Neon schema

The additive migration `database/migrations/0011_repair_camera_catalog_schema.sql` restores the camera freshness/catalogue columns. It uses `ADD COLUMN IF NOT EXISTS`, guarded constraints and `CREATE INDEX IF NOT EXISTS`, so it is safe to re-run.

Apply the migration in the Neon SQL Editor against the intended production branch. Do not apply it to an unidentified project or branch.

Verify the camera columns and source state:

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'traffic_cameras'
ORDER BY ordinal_position;

SELECT count(*) AS cameras FROM traffic_cameras;

SELECT id, enabled, integration_status, selected_for_new_incidents,
       last_success_at, last_error_at
FROM data_sources
WHERE id IN ('dgt-cameras', 'dgt-ettraffic', 'dgt-srti');
```

The camera table must contain:
`catalog_presence_status`, `last_seen_in_catalog_at`,
`last_catalog_processed_at`, `image_status`, `image_checked_at`,
`image_fetched_at`, `image_etag`, `image_last_modified`,
`image_content_hash`, `image_content_length`, and `image_error`.

A successful empty response from `GET /api/v1/cameras?limit=1` only proves that the endpoint works; it does not prove that provider acquisition has happened.

## 2. Configure the GitHub Actions worker

The worker supports two modes:
- Continuous mode for a persistent process host (not used by this project).
- One-shot mode (`npm run worker:start -- --once`) for GitHub Actions. Each scheduled run enqueues due captures, refreshes alert states, claims available work, performs capture/normalization and exits. Queue state and leases live in Neon, so no external persistent server is required.

Create these **GitHub Actions repository secrets** under Settings → Secrets and variables → Actions:

- `DATABASE_URL`: connection string for the production Neon branch used by the app. Prefer Neon’s pooled connection string where appropriate.
- `API_BASE_URL`: production HTTPS origin of the deployed app, e.g. `https://your-app-domain.example` (replace with the real domain).
- `API_ALLOWED_HOSTS`: hostname only, matching `API_BASE_URL`, e.g. `your-app-domain.example`.
- `INGESTION_API_TOKEN`: a long random secret, identical to the value configured in the app deployment environment.

The workflow sets `DATABASE_SSL=true`, `WORKER_CONCURRENCY=1` and a five-minute polling interval. Never commit these secrets or expose the ingestion token to browser code.

The scheduled workflow runs every five minutes and can also be started manually from the Actions tab. GitHub scheduled runs are best-effort, not a hard real-time scheduler; expect occasional delays. The database scheduler remains authoritative and idempotency keys plus Neon leases prevent duplicate processing if runs overlap or are retried.

After merging this PR to the default branch and configuring the four secrets, run the workflow manually once. A push to `main` does not activate eTraffic; activation requires the explicit `workflow_dispatch` checkbox. Confirm it completes and inspect its logs. A green workflow with all sources disabled is only a worker smoke test; it is not evidence of provider ingestion.

## 3. Activate a source only after endpoint-specific approval

The worker acquires a source only when both `data_sources.enabled` and its `source_process_schedules.enabled` are true.

Before activation:
1. Confirm the permission evidence covers the exact provider endpoint and the intended storage, processing and redistribution.
2. Run a controlled capture for the source using the authenticated ingestion API.
3. Inspect the immutable raw record, HTTP metadata, SHA-256, parser diagnostics and normalized output.
4. Confirm parser rejection rates, timestamps and geometries are plausible.

Do not enable DGT cameras merely because the separate NAP DATEX catalogue has a licence: that does not automatically establish the terms of the JSON catalogue and JPEG endpoint.

For eTraffic, activate only after the permission evidence for the exact endpoint has been recorded and approved. Do not turn on SRTI as a fallback; its live RDF capture has not yet been validated.

Only after approval, enable the intended source and its schedule together in a controlled SQL change. Keep the initial cadence conservative and observe several successful capture/normalization cycles before increasing load.

## 4. End-to-end acceptance

For each activated source, verify:
- A real provider HTTP response was received (not a synthetic fixture).
- An immutable `raw_records` row exists with a matching SHA-256 hash.
- Capture/normalization jobs reach `SUCCEEDED`; no growing `PENDING`, `FAILED` or `DEAD` backlog.
- `ingestion_runs` and `data_sources` freshness/status fields update.
- Normalized records are present in PostGIS with valid SRID 4326 geometries where location is expected.
- The public API returns those same records and the map renders them as live/provider data, clearly distinct from static datasets.

## Current execution boundary

The Neon schema is prepared, but the sources shown in production are still disabled. The GitHub Actions workflow must be merged, its four repository secrets configured, and a manual worker run validated before any provider schedule is enabled. Do not claim production ingestion is live until a real capture and normalization pass the acceptance checks above.
