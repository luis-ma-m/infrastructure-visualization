# Spain adaptive infrastructure layers

## Intended map behaviour

The Spain thematic layer is designed as a scale-dependent representation:

- Below zoom 7: one choropleth feature per autonomous community, using the latest available validated observation for the selected indicator.
- At zoom 7 and above: the autonomous-community fill disappears and road-segment geometry becomes the dominant infrastructure layer.
- Road-segment indicators must only be enabled when a source can be matched to a real road reference or geometry. An autonomous-community aggregate must never be copied onto every road in that community.

The map implementation adds the two zoom ranges to MapLibre layers, so the transition is handled by the renderer rather than by a delayed React state update. Road segments are still requested by the existing bounded viewport API.

## Basemap

MapLibre GL JS remains the rendering engine. MapTiler Streets v2 is the recommended production basemap when `NEXT_PUBLIC_MAPTILER_KEY` is configured. The key must be restricted to the production hostnames and must not be a secret server credential.

Without a key, the map falls back to OpenFreeMap Liberty so local development does not fail. The MapTiler free tier is intended for testing, prototypes and non-commercial use; commercial production should use a paid plan or another provider whose terms fit the deployment. Keep attribution visible.

## Database foundation

Migration `0011_territorial_indicators.sql` introduces:

- `indicator_datasets`: source, licence, source-file and parser metadata.
- `administrative_areas`: official administrative geometries and hierarchy.
- `territorial_indicators`: normalized numeric observations and their time/dimension metadata.
- `static_dataset_import_runs`: reproducible import audit trail.

The eight dataset records are registered by stable IDs. They remain separate from `road_events`, `road_observations` and `road_segments`.

## Structural audit

Run:

```bash
python3 scripts/audit_static_datasets.py
```

The script uses only the Python standard library. It prints workbook/sheet names, dimensions, first-row headers and sample rows. It is intentionally read-only and does not infer indicator meanings.

## Important implementation gate

The source workbooks have not yet been mapped to canonical indicator definitions. Before inserting records into `territorial_indicators`, the audit output must be reviewed to establish:

1. Exact header and sheet mapping for every workbook.
2. Geographic codes and granularity (national, CCAA, province, road or road segment).
3. Reference period, units, denominators and whether values are rates, totals or indices.
4. Source organisation, source URL and redistribution terms.
5. Whether a road-level join is explicitly supported by the source.

The territorial GeoJSON endpoint returns validated observations joined to administrative geometries. It intentionally returns 503 until migration 0011 and both the administrative geometry and indicator data have been imported. Do not fill missing values with zero or render territorial values as road-level measurements.

## API

`GET /api/v1/indicators/territories?datasetId=...&indicatorCode=...&level=AUTONOMOUS_COMMUNITY`

Returns a GeoJSON FeatureCollection with the latest observation per administrative area, its period, unit, dimensions and provenance fields.

## Remaining work before production enablement

- Run the workbook audit and commit its reviewed schema mapping.
- Import official IGN/CNIG administrative boundaries with required attribution.
- Implement the idempotent XLSX-to-indicator importer and its tests.
- Add a dataset/indicator catalogue API and selector in the map sidebar.
- Normalize choropleth values using a documented classification method (not a fixed assumed 0–1 scale).
- Implement road-level indicator matching only for datasets with compatible road references.
- Add integration tests for zoom thresholds, missing values, source attribution and viewport performance.
- Configure a hostname-restricted MapTiler key in the deployment environment.
