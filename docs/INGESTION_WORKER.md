# Independent ingestion worker

The worker is a Node.js process, not a Vercel Function, and does not depend on browser traffic or user sessions. In production, GitHub Actions starts it in one-shot mode after pushes to `main` and on the five-minute schedule; the same process can also run persistently on a dedicated host.

## Architecture

- PostgreSQL is the durable scheduler, queue and lease authority.
- `source_process_schedules` holds per-source capture cadence and enablement.
- `source_process_jobs` records scheduled work, retries, counters, errors and completion.
- `source_process_leases` provides an atomic lease per source and process type. A worker can reclaim a lease after its expiry.
- In persistent mode, the worker polls every 15 seconds by default. In the production one-shot workflow, each invocation creates due capture jobs, claims work using row locks and executes authenticated server-side API requests.
- Each one-shot invocation drains up to four batches by default. This is important because a successful CAPTURE enqueues a NORMALIZE job; the next batch can claim and process that dependent job immediately instead of leaving it pending until the next five-minute GitHub Actions schedule. The batch limit is configurable with `WORKER_MAX_BATCHES_PER_CYCLE` (1–20) to keep scheduled runs bounded.
- Capture jobs call the existing authenticated `POST /api/v1/ingestion/sources/{sourceId}/run` endpoint and pass the durable job `idempotency_key` in the `Idempotency-Key` header. The API persists the response with the raw capture in one transaction so a retry after a response timeout replays the original capture. eTraffic captures enqueue a separate normalization job against the persisted raw record.
- Retry delay is exponential with jitter and is persisted in PostgreSQL. Jobs become `DEAD` after their configured maximum attempts.
- A missed schedule does not create an unbounded catch-up burst; the next capture is scheduled from the current time.

The worker never receives provider URLs from job payloads. It calls a fixed application API base URL, and source connectors retain their existing host/path allowlists and redirect restrictions.

## Why not Vercel Cron

The required DGT SRTI cadence is five minutes. Vercel Cron is a trigger for a Vercel Function, not a persistent worker. On Hobby, schedules more frequent than daily are not supported; Pro and Enterprise support minute-level cron. Cron invocations do not automatically retry on failure. The persistent worker avoids tying the capture loop to a serverless invocation, while PostgreSQL leases and job state provide retry and recovery.

## Run locally

Requirements: Node.js 22+, PostgreSQL with migrations `0001` through `0007` applied, and a deployed application with the authenticated ingestion endpoints.

Required environment variables:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for scheduler, jobs and leases |
| `API_BASE_URL` | Fixed HTTPS origin of the deployed application, e.g. `https://your-preview.example` |
| `API_ALLOWED_HOSTS` | Comma-separated exact hostname allowlist; the worker refuses any API origin not in this list |
| `INGESTION_API_TOKEN` | Server-side bearer token accepted by the ingestion routes |

Optional:

| Variable | Default | Purpose |
|---|---:|---|
| `DATABASE_SSL` | `false` | Enable TLS with certificate verification |
| `WORKER_ID` | generated | Stable process identifier for logs |
| `WORKER_POLL_INTERVAL_MS` | `15000` | Scheduler/queue poll interval |
| `WORKER_CONCURRENCY` | `1` | Maximum concurrently claimed jobs, capped at 8 |
| `WORKER_NORMALIZATION_TIMEOUT_MS` | `120000` | Normalization API timeout |
| `WORKER_MAX_BATCHES_PER_CYCLE` | `2` | Maximum queue batches processed by a one-shot worker invocation (1–20) |

Run:

```bash
npm ci
npm run worker:start
```

Or build a container:

```bash
docker build -f Dockerfile.worker -t road-intelligence-worker .
docker run --env-file .env.worker road-intelligence-worker
```

Do not commit `.env.worker`. Keep `DATABASE_URL` and `INGESTION_API_TOKEN` only in the worker host's secret store.

## Enablement

All schedules are seeded disabled. The source must also be enabled. Do not execute these statements until the provider endpoint, parser, licence and Preview behaviour have been validated:

```sql
UPDATE data_sources SET enabled = true WHERE id = 'dgt-srti';
UPDATE source_process_schedules
SET enabled = true, next_run_at = now(), updated_at = now()
WHERE source_id = 'dgt-srti' AND process_type = 'CAPTURE';
```

DGT SRTI now has a versioned RDF/DATEX II parser and the worker enqueues normalization after capture. Keep SRTI disabled until a first real raw capture has been inspected against the published ontology and the DGT terms have been checked. DGT cameras and eTraffic also remain disabled until their terms of use are reviewed and the respective normalization/image workflows are validated.

## Stop and recovery

- Stop the process with SIGTERM or SIGINT. It stops polling and closes its database pool.
- To pause one source, set its schedule `enabled = false`. Also set `data_sources.enabled = false` to prevent manual ingestion.
- To stop all acquisition, stop the worker process and disable all source schedules.
- Each claim receives a fresh UUID lease token. Heartbeats, success and failure transitions require the matching unexpired token and lease row; a stale worker cannot renew or complete a reclaimed job. A process crash leaves a lease that expires after 15 minutes. Another worker can reclaim the job after expiry.
- Failed jobs retry with exponential backoff and jitter; after `max_attempts`, they become `DEAD` and require operator review.
- Inspect `source_process_jobs`, `source_process_leases`, `source_process_schedules` and `ingestion_runs` for operations.

## Current limitations

- The DGT SRTI parser is implemented as dgt-srti-rdf-v1 and covered by ontology-shaped synthetic tests; no live capture has yet been validated. The worker can enqueue SRTI normalization, but its source and schedule intentionally remain disabled.
- The current camera ingestion endpoint still captures and normalizes the catalogue in one request; it must be split before claiming fully independent camera normalization.
- eTraffic normalization is supported by the existing raw-record endpoint, but its source schedule remains disabled pending licence review.
- This worker is an independently deployable process; it is not deployed by Vercel automatically. A persistent host/container platform must run at least one replica.
