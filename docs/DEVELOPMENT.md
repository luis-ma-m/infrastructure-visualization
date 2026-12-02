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

Apply all ordered SQL migrations:
```bash
for migration in database/migrations/*.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration"
done
```

Install dependencies and start the application:
```bash
npm ci
npm run dev
```

## Architecture contracts

- [Normalization contract](NORMALIZATION_CONTRACT.md): parser versioning, canonical event mapping, geometry/time validation, error isolation and append-only history.
- `DataSourceConnector.fetchLatest()` returns one raw provider capture. It does not return normalized events; parsers consume persisted raw records offline.
- `road_event_history` is idempotent per `(road_event_id, raw_record_id, parser_version)`. A new parser version can therefore preserve a distinct normalized snapshot for the same raw capture.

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

## Manual DGT SRTI raw capture

The first connector is deliberately limited to capturing and preserving the provider response. It does **not** yet parse RDF into normalized `road_events`; successful captures remain in `raw_records` with `processing_status = 'PENDING'`. They therefore do not appear as event markers in the map until the parser/normalization stage is implemented.

1. Configure a long random `INGESTION_API_TOKEN` in the server environment. Never expose it through a `NEXT_PUBLIC_*` variable.
2. Confirm the DGT source metadata and license terms, then explicitly enable the source in the database:

```sql
UPDATE data_sources SET enabled = true, updated_at = now() WHERE id = 'dgt-srti';
```

3. Trigger one capture from a trusted operator environment:

```bash
curl -X POST \
  -H "Authorization: Bearer $INGESTION_API_TOKEN" \
  https://YOUR_HOST/api/v1/ingestion/sources/dgt-srti/run
```

The endpoint is authenticated and only registered for `dgt-srti`. The connector allows HTTPS to the exact DGT Infocar RDF path, rejects redirects, accepts RDF/XML media types, enforces a 20 MiB payload limit and a 20-second request timeout. Each successful request stores the exact response bytes, SHA-256, media type, fetch timestamp and optional HTTP Last-Modified/ETag metadata. Repeated captures are retained even when their hashes match.

The connector's metadata follows the DGT SRTI listing in the National Access Point: RDF/Linked Data DATEX II, Spain excluding Catalonia and the Basque Country, an advertised refresh interval of up to five minutes, and Creative Commons Attribution listed as the license. Check the current DGT legal terms and the exact license version before redistribution or commercial use. The NAP's publication of a resource does not guarantee that the endpoint is reachable at every moment.

No scheduled polling is enabled by this change. Run the endpoint manually until retry policy, operational monitoring and normalization are ready.


## DGT eTraffic incidents and cameras

Two additional DGT products are registered independently from the DGT SRTI RDF endpoint:

- `dgt-ettraffic`: the eTraffic `getFilteredData` POST endpoint. The connector stores the exact Base64/XOR-encoded response bytes. The versioned parser decodes the response offline, validates each item and geometry, and writes canonical traffic events plus append-only history. The observed XOR key byte is `0x66` (the first character of the DGT web client's decoder default); this is an obfuscation layer, not cryptographic protection. The decoder is versioned and must be revisited if the DGT web client changes.
- `dgt-cameras`: the public JSON camera catalogue. The connector stores the exact catalogue bytes, then parses the persisted capture with `dgt-camera-catalog-v1` into the separate `traffic_cameras` table. Cameras are infrastructure observation points, not traffic events or road defects.

All three DGT sources remain disabled by default. No scheduler or background polling is configured.

### Manual eTraffic incident capture and normalization

After reviewing DGT terms and explicitly enabling `dgt-ettraffic`, capture once:

```bash
curl -X POST \
  -H "Authorization: Bearer $INGESTION_API_TOKEN" \
  https://YOUR_HOST/api/v1/ingestion/sources/dgt-ettraffic/run
```

The response includes the `rawRecordId`. Normalize that persisted capture separately:

```bash
curl -X POST \
  -H "Authorization: Bearer $INGESTION_API_TOKEN" \
  https://YOUR_HOST/api/v1/normalization/raw-records/RAW_RECORD_UUID/run
```

The parser keeps DGT's `nivelServicio` as source-specific provenance, not canonical severity. `fechaInicio` is preserved verbatim because the observed feed supplies no timezone offset. Missing records in later snapshots are not interpreted as cleared. Unmapped classifications remain `UNKNOWN`; "Daños en la vía" is not automatically classified as a physical infrastructure defect.

### Manual camera catalogue import and query

After explicitly enabling `dgt-cameras`, import the current catalogue:

```bash
curl -X POST \
  -H "Authorization: Bearer $INGESTION_API_TOKEN" \
  https://YOUR_HOST/api/v1/ingestion/sources/dgt-cameras/run
```

Query imported camera metadata with `GET /api/v1/cameras` (optional WGS84 `bbox=west,south,east,north` and `limit`). Current JPEG frames are proxied through `GET /api/v1/cameras/{id}/image`; only numeric IDs and the fixed DGT host/path are accepted. Images are cached briefly for 20 seconds and are not archived. The catalogue's `fecha` value is retained as source text, without assuming a timezone.

The supplied endpoint observations establish the technical shape of the API, not a licence to redistribute its data or images. Keep `redistribution_allowed` unresolved until DGT terms are checked. Do not expose the image proxy as a general URL fetcher.


### Source timestamps and transport metadata

HTTP `Last-Modified` is retained only in the raw capture's transport metadata. It is not assigned to `raw_records.source_updated_at` unless the provider explicitly documents that it represents the source's update time. DGT SRTI, eTraffic and camera catalogue captures currently leave `source_updated_at` NULL.

### Conservative eTraffic normalization

The parser currently maps only the direct observed DGT cause labels `Accidente`, `Obras` and `Meteorológicos` to their corresponding canonical categories. Subcauses and road subtypes remain in provenance and do not independently imply canonical categories. Only the observed explicit `active` status maps to `ACTIVE`; other status strings remain `UNKNOWN` until validated. The disappearance of a record from a later feed capture never resolves or clears an event.

### Next ingestion milestone (not part of this PR)

Before enabling scheduled ingestion, add per-source mutual exclusion for ingestion runs. The reservation must be atomic in the database so two concurrent requests or scheduler invocations cannot start overlapping runs for the same source. Manual ingestion remains available for the current milestone.
