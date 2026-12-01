# Local development

## Requirements
- Node.js 22 (LTS).
- Docker with Docker Compose.
- PostgreSQL client tools (`psql`) for applying migrations.

## Start PostGIS
```bash
docker compose up -d postgis
```

Copy `.env.example` to `.env.local` and set:
```dotenv
DATABASE_URL=postgresql://roadintel:roadintel_local@localhost:5432/road_intelligence
DATABASE_SSL=false
NEXT_PUBLIC_MAP_STYLE_URL=https://demotiles.maplibre.org/style.json
```

Apply the initial schema:
```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/0001_initial_schema.sql
```

Install dependencies and start the application:
```bash
npm install
npm run dev
```

## API
- `GET /api/v1/health` checks PostgreSQL and PostGIS readiness.
- `GET /api/v1/sources` returns the persistent source registry.

A successful health response confirms connectivity and the PostGIS extension. It does not mean that any external data connector is running.

## Data model boundaries
- `raw_records.payload_bytes` is the mandatory canonical capture and stores the exact bytes received from the provider, regardless of media type. Compute `content_hash` from these exact bytes. `payload_text` and `payload_json` are optional parsed projections for querying; JSONB is not byte-faithful and must never be treated as the original capture.
- Raw payload bytes, parsed projections and source provenance cannot be updated or deleted through ordinary SQL operations. If a legal retention/deletion requirement arises, implement a separately authorised, audited retention procedure rather than weakening the normal ingestion path.
- Repeated captures remain independently auditable; the hash is indexed but is not unique, so identical captures are retained.
- `road_event_history` stores append-only normalized snapshots keyed by event and raw capture. Ingestion code must write a snapshot for each accepted source update; the current `road_events` row is only the latest normalized state.
- `road_events` stores normalized events and references their raw record. Provider observation timestamps are nullable; ingestion time is tracked separately and must not be substituted as if it were the source observation time.
- `road_observations` stores measurements independently from events.
- `road_segments` stores source-linked road geometry.
- `event_groups` and `event_group_members` provide reversible grouping for future deduplication.

The initial source rows are metadata seeds only. All are disabled and marked planned. License and redistribution fields must be reviewed before ingestion or commercial use.
