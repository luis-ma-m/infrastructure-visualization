# France expansion — implementation status

This file tracks what is implemented in PR #29 and what remains deliberately blocked pending real-source validation. The migration and read APIs are infrastructure, not proof that external datasets have been imported.

## Implemented in this PR

- Migration `0015_france_geographic_expansion.sql`:
  - adds FR administrative levels and national codes without removing Spanish levels;
  - creates dedicated road-section condition and historical crash tables;
  - creates source coverage metadata;
  - seeds public France source registry entries with authentication type NONE;
  - creates disabled capture schedules for the directly pollable public feeds.
- Canonical country-scoped routes: `GET /api/v1/{country}/administrative-areas`, `/api/v1/{country}/road-section-conditions`, `/api/v1/{country}/historical-crashes` and `/api/v1/{country}/sources` (ISO 3166-1 alpha-2 path segment, e.g. `/api/v1/fr/...` or `/api/v1/es/...`).
- Every country-scoped response includes top-level `country` and `countryCode` fields, in addition to the country filter used by the query. A conflicting `?country=` query parameter is rejected with HTTP 400.
- Existing unscoped routes remain available for backwards compatibility; new integrations should use the country-scoped routes.
- Administrative areas support level/parent/bbox filters; road-section conditions and historical crashes support year/bbox filters and bounded GeoJSON output. Crash records retain location precision and do not receive invented coordinates.

## Not yet implemented / not to be marked complete

- Boundary downloader/importer for IGN API Carto and its actual field/code mappings.
- RRN / PR / abscissa import and verified EPSG:2154 transformation.
- OSM and BD TOPO download, licence-aware ingestion, and de-duplication against RRN.
- Bison Futé XML directory discovery, file capture, DATEX II parsing, event lifecycle and geometry validation.
- QTV-DIR bundle capture (XML + reference CSV + publication date), units and sensor matching.
- DiaLog DATEX II parser, restriction lifecycle and legal-order provenance.
- BAAC multi-file annual joins, schema version handling and location precision classification.
- TMJA and IQRN file importers, line geometry transformation and source-vintage metadata.
- Map UI controls/visual layers for French boundaries, traffic, historical crashes, TMJA and pavement sections.
- Connector registration in ingestion API, worker capture/normalization routing, integration tests and CI verification.

## Release gate

Do not enable schedules or set any France source to ACTIVE until a connector and parser have passed contract tests against a captured live payload. Do not claim France data coverage from seeded registry rows alone.
