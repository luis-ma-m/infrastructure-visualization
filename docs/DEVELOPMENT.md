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

## Manual DGT SRTI capture and normalization

The DGT SRTI connector captures and preserves the exact RDF/XML response. Parser dgt-srti-rdf-v1 then reads the persisted capture offline and writes canonical road_events plus append-only road_event_history. It never fetches the provider itself.

1. Configure a long random INGESTION_API_TOKEN in the server environment. Never expose it through a NEXT_PUBLIC_* variable.
2. Confirm current DGT terms and source metadata. Keep the source disabled until a first live capture has been reviewed.
3. For a controlled operator test, enable only the source row:

```sql
UPDATE data_sources SET enabled = true, updated_at = now() WHERE id = 'dgt-srti';
```

4. Trigger one capture from a trusted operator environment:

```bash
curl -X POST \
  -H "Authorization: Bearer $INGESTION_API_TOKEN" \
  -H "Idempotency-Key: srti-manual-$(date +%s)" \
  https://YOUR_HOST/api/v1/ingestion/sources/dgt-srti/run
```

5. Take the returned rawRecordId and normalize the immutable capture:

```bash
curl -X POST \
  -H "Authorization: Bearer $INGESTION_API_TOKEN" \
  https://YOUR_HOST/api/v1/normalization/raw-records/RAW_RECORD_UUID/run
```

The parser recognizes RDF SituationRecord resources linked from Situation subjects, preserves source type/version/severity/status and comments in provenance, reads GeoSPARQL WKT, and falls back to WGS84 TPEG point coordinates when no WKT geometry is supplied. It accepts WKT without a CRS declaration or explicitly marked CRS84/EPSG:4326 only. It does not transform unknown coordinate systems.

Canonical category mapping is deliberately narrow: Accident, Roadworks, GeneralObstruction, AbnormalTraffic, WeatherRelatedRoadConditions, PoorEnvironmentConditions and RoadSurfaceCondition. All other source classes remain UNKNOWN. Only explicit active and planned validity statuses are mapped; other values remain UNKNOWN. The parser requires explicit timezone offsets before converting source timestamps to UTC. Validity start/end, record creation time and record version time remain separate fields.

Records without usable geometry are retained in the event API but do not appear as point markers on the map. Missing records in later captures never imply that an event has cleared. No road-surface or infrastructure-defect claim is inferred from a traffic event.

Automated parser tests currently use an ontology-shaped synthetic fixture derived from the published NAP SPARQL model. They validate parser mechanics, not the current live endpoint payload. Before scheduled production activation, inspect at least one real immutable capture, verify all actual RDF structures and coordinate reference systems, and check the DGT legal terms. The NAP describes an update interval of up to five minutes and Creative Commons Attribution, but points users to DGT's legal notice for terms. The feed covers Spain excluding Catalonia and the Basque Country.

No SRTI schedule is enabled by this implementation.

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


### DGT eTraffic P0 activation and P1 monitoring

Migration `0014_activate_dgt_ettraffic_p0.sql` enables the eTraffic source and its five-minute CAPTURE schedule. Apply it only after confirming the ingestion worker is running with `DATABASE_URL`, `API_BASE_URL`, `API_ALLOWED_HOSTS` and `INGESTION_API_TOKEN`. The migration does not start or provision the worker process. After the first capture, inspect the immutable raw record and normalization diagnostics before relying on the resulting events. Do not redistribute DGT data externally until the applicable DGT terms have been reviewed.

The versioned eTraffic parser maps common restriction/closure phrases to `ROAD_CLOSURE`, stopped or broken vehicles and objects in the carriageway to `OBSTRUCTION`, and explicit hazards such as landslides to `HAZARD`. The exact original cause and subcause remain in provenance. Unrecognized phrases remain `UNKNOWN`.

Events without valid geometry remain persisted as road events. Use `GET /api/v1/events?bbox=...&includeUnlocated=true` to retrieve viewport events together with records that cannot be placed on the map. The UI lists those records separately and never fabricates coordinates.

The source health endpoint reports `STALE` when processed captures stop arriving. It also detects an enabled schedule that has not produced its first processed capture after the schedule is overdue. The alert worker persists this as a `STALE_SOURCE` alert, and the Sources workspace refreshes health every 30 seconds.
