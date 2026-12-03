# Production ingestion recovery runbook

This runbook covers the production incident observed on 2026-12-03:
- `GET /api/v1/cameras` fails with PostgreSQL SQLSTATE `42703` (undefined column).
- The durable ingestion worker is an independent process and is not deployed by Vercel.
- Source schedules and source enablement are deliberately disabled by default.

## 1. Repair the camera schema safely

The additive migration `database/migrations/0011_repair_camera_catalog_schema.sql` restores the complete set of camera freshness/catalogue columns. It uses `ADD COLUMN IF NOT EXISTS`, guarded constraints and `CREATE INDEX IF NOT EXISTS`, so it is safe to re-run.

Before applying it, confirm that the production database is the intended Neon project/branch and that migrations 0001–0004 have already been applied (the `traffic_cameras` table must exist). Do not apply it to an unidentified database.

Apply the full contents of migration 0011 in the Neon SQL Editor against the production branch. This is an additive repair; it does not delete or rewrite camera records.

Verify:

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'traffic_cameras'
ORDER BY ordinal_position;

SELECT count(*) AS cameras
FROM traffic_cameras;

SELECT id, enabled, integration_status, last_success_at, last_error_at
FROM data_sources
WHERE id IN ('dgt-cameras', 'dgt-ettraffic', 'dgt-srti');
```

The camera table must contain:
`catalog_presence_status`, `last_seen_in_catalog_at`,
`last_catalog_processed_at`, `image_status`, `image_checked_at`,
`image_fetched_at`, `image_etag`, `image_last_modified`,
`image_content_hash`, `image_content_length`, and `image_error`.

Then smoke-test `GET /api/v1/cameras?limit=1`. A successful empty result is not proof of acquisition; inspect the source and raw capture state too.

## 2. Run the independent ingestion worker

The worker must run continuously on a persistent container host (for example, the existing Coolify/OVH infrastructure). It is not a Vercel Function and must not be deployed as one.

Build from the merged repository revision:

```bash
docker build -f Dockerfile.worker -t road-intelligence-worker .
```

Configure these secrets/environment variables in the persistent host:
- `DATABASE_URL`: same production Neon branch used by the app.
- `DATABASE_SSL=true` when the Neon connection requires TLS; certificate verification remains enabled.
- `API_BASE_URL`: production HTTPS origin of this app.
- `API_ALLOWED_HOSTS`: exact hostname from `API_BASE_URL`.
- `INGESTION_API_TOKEN`: same secret configured for the ingestion API.
- Optional: `WORKER_CONCURRENCY=1`, `WORKER_POLL_INTERVAL_MS=15000`.

Start one replica initially. Confirm logs contain `Worker started`, then confirm polling cycles do not report database/API errors. Do not expose `INGESTION_API_TOKEN` to the browser or commit it to Git.

## 3. Activate sources only after live validation and licence approval

The worker will not acquire a source unless both `data_sources.enabled` and its `source_process_schedules.enabled` are true.

Before activation:
1. Confirm the provider's current terms and the specific right to store, process and publicly redistribute the exact endpoint data.
2. Execute a controlled manual capture for the source using the authenticated ingestion endpoint.
3. Inspect the immutable raw record, HTTP metadata, SHA-256, parser diagnostics and normalized output.
4. Confirm no material parser rejection and that timestamps/geometries are plausible.

Do not enable DGT cameras merely because the separate NAP DATEX catalogue has a licence: the repository documentation explicitly says this does not establish the terms of the JSON catalogue and JPEG endpoint.

For eTraffic, activate only after the permission evidence for the exact endpoint has been recorded in the repository and approved. Do not turn on SRTI as a fallback; its live RDF capture has not yet been validated.

After approval, enable only the intended source and its schedule in a controlled SQL change. Keep the initial cadence conservative and observe several successful capture/normalization cycles before increasing load.

## 4. End-to-end acceptance

For each activated source, verify all of the following:
- A real provider HTTP response was received (not a synthetic fixture).
- An immutable `raw_records` row exists with a matching SHA-256 hash.
- The capture/normalization jobs reach `SUCCEEDED`; no growing `PENDING`, `FAILED` or `DEAD` backlog.
- `ingestion_runs` and `data_sources` freshness/status fields update.
- Normalized records are present in PostGIS with valid SRID 4326 geometries where location is expected.
- The public API returns those same records and the map renders them as live/provider data, clearly distinct from static datasets.

## Current execution boundary

The GitHub change repairs the schema definition and strengthens CI coverage. Applying a migration to production, configuring a persistent worker, and activating provider schedules require access to the production database and worker secret store. Do not claim production recovery until those actions and the acceptance checks above have actually completed.
