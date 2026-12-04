# Spain adaptive infrastructure indicators

## User-facing behaviour

- At zoom levels below 7, the map can show a choropleth for the selected community-level dataset.
- At zoom 7 and above, the CCAA fill disappears and the existing road-segment geometry layer becomes visible.
- The pavement dataset has an explicit severity selector (severe, moderate, none/slight); the API filters the selected category before calculating the colour scale.
- The high-capacity network dataset is shown by autonomous community and reference year.
- Clicking a CCAA polygon opens its value, unit and reference year.
- The separate **Spain data** workspace exposes all eight datasets as a filterable historical table, including territory, category/dimension, unit and the source-row locator.

Road geometry at high zoom is the existing road-segment dataset. None of the eight static workbooks provides a verified road-segment identifier, so no national or regional aggregate is copied onto individual roads.

## Workbook mapping

All eight source files are parsed from the `Datos` worksheet. The importer preserves source hashes, parser version, year, unit, dimensions and source locator.

| Dataset | Canonical indicator | Geographic level | Dimensions |
|---|---|---|---|
| Deterioro del pavimento | `pavement_deterioration_share` | CCAA (15 communities reported) | severity |
| Índice de peligrosidad RCE | `road_danger_index` | Spain | network scope |
| Longitud de red por titularidad | `network_length` | Spain | ownership |
| Mortalidad y lesiones graves | `road_safety_outcome` | Spain | victim indicator |
| Necesidades de inversión | `investment_need` | Spain | series and publication year |
| Red de gran capacidad | `high_capacity_network_length` | CCAA + separate Ceuta/Melilla aggregate | none |
| Tráfico por tipo de carretera | `traffic_volume` | Spain | road type |
| Transporte interior de viajeros | `domestic_passenger_km` | Spain | mode |

Blank source rows are skipped, not converted to zero. The Ceuta/Melilla combined aggregate is retained as a separate non-administrative aggregate and is not drawn as a CCAA polygon. Missing territories in the pavement workbook remain missing.

## Audited source row counts

The current workbook parser run produced **534 observations across eight datasets**. Blank cells/rows that do not contain a numeric observation are not synthesized as zero.

| Dataset ID | Imported observations |
|---|---:|
| pavement-deterioration | 60 |
| road-danger-index | 50 |
| network-length-ownership | 100 |
| road-safety-outcomes | 64 |
| investment-needs | 8 |
| high-capacity-network | 144 |
| traffic-by-road-type | 100 |
| domestic-passenger-transport | 8 |
| **Total** | **534** |

The 534 observations comprise 330 national records, 196 CCAA records and 8 Ceuta/Melilla combined aggregate records. The geometry import stores 17 CCAA polygons and 2 autonomous-city polygons separately.

## Database and import

Migrations:

- `0011_territorial_indicators.sql`: dataset catalogue and administrative geometries.
- `0012_static_indicator_observations.sql`: canonical static observations and source provenance metadata.

Apply the repository's normal migration process, then run:

```bash
npm run data:import:spain
```

The importer:

1. Parses the eight committed XLSX files using the Python standard library.
2. Downloads the 2024 NUTS level-2 GeoJSON geometry from Eurostat GISCO.
3. Maps Spanish NUTS2 codes to the workbook's CCAA codes and upserts the geometries into PostGIS.
4. Inserts indicator rows idempotently using dataset, indicator, geography, year, dimensions and source hash.
5. Writes a `static_dataset_import_runs` audit record for each workbook.

It requires `DATABASE_URL`, Python 3 and the existing Node `pg` dependency. The import is transactional; a failed boundary download, invalid workbook row or database write rolls back the import.

## APIs

- `GET /api/v1/indicators`: catalogue, imported row counts, years, units and source metadata.
- `GET /api/v1/indicators/series?datasetId=...`: historical observations, optionally filtered by `indicatorCode` and `areaCode`.
- `GET /api/v1/indicators/territories?datasetId=...&indicatorCode=...&dimensionKey=severity&dimensionValue=Grave`: latest available value per CCAA as GeoJSON.

## Geometry and attribution

CCAA display geometry is sourced from Eurostat GISCO NUTS 2024, level 2, 1:10M, EPSG:4326. The importer stores 17 autonomous communities and the two autonomous cities (Ceuta and Melilla) as separate administrative-area types. The two cities are not included in the CCAA choropleth. It is suitable for a national-scale thematic overview, not cadastral or legal boundary work. The importer stores the geometry source and version with each area. Map attribution must retain **Eurostat GISCO, NUTS 2024**.

For legal/administrative boundary precision, the official IGN/CNIG boundary product remains the preferred future upgrade. Its current download is much larger and carries mandatory IGN attribution under CC-BY 4.0.

## Basemap provider

MapLibre GL JS is the renderer. MapTiler Streets v2 is the recommended production basemap when `NEXT_PUBLIC_MAPTILER_KEY` is configured and the key is restricted to the deployed hostnames. The free MapTiler tier is for testing/prototypes/non-commercial use; commercial production requires a suitable paid plan. Without a key, the app uses OpenFreeMap Liberty as a no-key fallback. Preserve provider attribution.

## Validation

- `scripts/audit_static_datasets.py` reports workbook sheets, headers, samples and description/provenance notes.
- `scripts/parse_static_datasets.py` validates canonical parsing and unmapped CCAA names.
- The dedicated GitHub Actions audit uploads both reports and fails if any workbook rows cannot be normalized.
- The main CI applies migrations 0001–0012, verifies PostGIS and runs tests, worker smoke tests, typecheck, lint and build.

## Data limitations

- The road danger index is an RCE-level annual series, not a road-by-road risk score.
- Network length, traffic, passenger transport, mortality and investment series are national aggregates or categorical breakdowns, not spatial measurements per road.
- The pavement deterioration dataset covers 15 communities in the source slide; missing communities are not inferred.
- The high-capacity network workbook contains a combined Ceuta/Melilla aggregate and blank individual city rows.
- Historical investment amounts are in nominal euros of each publication year and are not inflation-adjusted.
- The network length source excludes municipal roads and records historical data gaps described in the workbook.
