# France expansion — implementation status

This file tracks what is implemented in PR #29 and what remains deliberately blocked pending real-source validation. The migration and read APIs are infrastructure, not proof that external datasets have been imported.

## Implemented in PR #29 (schema/API foundation)

- Migration `0016_france_geographic_expansion.sql`:
  - adds FR administrative levels and national codes without removing Spanish levels;
  - creates dedicated road-section condition and historical crash tables;
  - creates source coverage metadata;
  - seeds public France source registry entries with authentication type NONE;
  - creates disabled capture schedules for the directly pollable public feeds.
- Canonical country-scoped routes: `GET /api/v1/{country}/administrative-areas`, `/api/v1/{country}/road-section-conditions`, `/api/v1/{country}/historical-crashes` and `/api/v1/{country}/sources` (ISO 3166-1 alpha-2 path segment, e.g. `/api/v1/fr/...` or `/api/v1/es/...`).
- Every country-scoped response includes top-level `country` and `countryCode` fields, in addition to the country filter used by the query. A conflicting `?country=` query parameter is rejected with HTTP 400.
- Existing unscoped routes remain available for backwards compatibility; new integrations should use the country-scoped routes.
- Administrative areas support level/parent/bbox filters; road-section conditions and historical crashes support year/bbox filters and bounded GeoJSON output. Crash records retain location precision and do not receive invented coordinates.

## Implemented by the geodata import pipeline

- Migration `0017_france_road_reference_markers.sql` stores RRN PR markers with original Lambert-93 X/Y and explicit PostGIS EPSG:2154 to EPSG:4326 geometry.
- `scripts/import_france_geodata.mjs` imports IGN regions/departments/communes, DGITM RRN 2026 metropolitan links, RRN 2026 PR markers and the public metropolitan OSM road extract. Original source payloads are captured immutably with hashes, vintages, licences and original CRS WKT; imports use idempotent upserts and write coverage/ingestion metadata.
- `GET /api/v1/{country}/road-reference-markers` exposes bounded, bbox-filtered GeoJSON PR markers with original Lambert-93 X/Y and transformed WGS84 geometry. The global map includes All countries / Spain / France selection and recentres on the selected country. French region, department and commune boundaries are displayed at progressively closer zooms; clicking a region/department/commune zooms into it, and commune polygons are requested only for the current viewport at zoom 9+.
- `.github/workflows/france-geodata-import.yml` provides an operator-triggered import workflow. It does not run on push and does not activate live event feeds.

## Not yet implemented / not to be marked complete

- BD TOPO selective import and field-level comparison/deduplication against RRN/OSM.
- The daily OSM snapshot refresh is automated but currently reimports the published snapshot rather than applying minute diffs; annual RRN and IGN boundary refreshes remain manual.
- Bison Futé XML directory discovery, file capture, DATEX II parsing, event lifecycle and geometry validation.
- QTV-DIR bundle capture (XML + reference CSV + publication date), units and sensor matching.
- DiaLog DATEX II parser, restriction lifecycle and legal-order provenance.
- BAAC multi-file annual joins, schema version handling and location precision classification.
- TMJA and IQRN file importers, line geometry transformation and source-vintage metadata.
- Dedicated map layers and UI for QTV-DIR observations, DiaLog restrictions, BAAC historical crashes, TMJA and IQRN pavement sections.
- Connector registration in ingestion API, worker capture/normalization routing, integration tests and CI verification.

## Release gate

Do not enable live event/traffic schedules until each connector and parser has passed contract tests against a captured live payload. Geometry sources may become ACTIVE only after importer completeness and CRS checks. Never infer nationwide event/traffic coverage from road-network geometry.
