# France expansion — implementation status

This file tracks what is implemented in PR #29 and what remains deliberately blocked pending real-source validation. The migration and read APIs are infrastructure, not proof that external datasets have been imported.

## Implemented in this PR

- Migration `0015_france_geographic_expansion.sql`:
  - adds FR administrative levels and national codes without removing Spanish levels;
  - creates dedicated road-section condition and historical crash tables;
  - creates source coverage metadata;
  - seeds public France source registry entries with authentication type NONE;
  - creates disabled capture schedules for the directly pollable public feeds.
- `GET /api/v1/administrative-areas`: country/level/parent/bbox-filtered GeoJSON.
- `GET /api/v1/road-section-conditions`: bounded, country/year-filtered GeoJSON for IQRN-style section data.
- `GET /api/v1/historical-crashes`: bounded, year-filtered crash features, retaining location precision and avoiding invented coordinates.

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
