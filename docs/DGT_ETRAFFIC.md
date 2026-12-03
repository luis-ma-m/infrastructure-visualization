# DGT eTraffic incident source

## Source selection and operational state

DGT eTraffic is selected as the canonical source for future DGT traffic incidents through `data_sources.selected_for_new_incidents = true`.

Selection is not activation. After migration 0010:

| State | eTraffic | SRTI/RDF |
|---|---|---|
| Selected for future incidents | Yes | No |
| Source enabled for acquisition | No | No |
| Capture schedule exists | Yes, 300-second interval | Existing row retained |
| Capture schedule enabled | No | No |
| Capture performed by this migration | No | No |
| New data normalized by this migration | No | No |

The source and its schedule require a separate, explicit operational activation. Migration 0010 does not enable either one and does not enqueue a capture. The worker only enqueues due capture schedules whose `enabled` flag is true; the source capture endpoint independently rejects a disabled source.

The SRTI connector, parser and already stored raw captures remain available for historical replay. Its schedule is disabled so it cannot acquire new RDF captures.

## Direct provider endpoint

New DGT road incidents are intended to be acquired from the JSON endpoint used by the public eTraffic web application:

`POST https://etraffic.dgt.es/etrafficWEB/api/cache/getFilteredData`

The connector sends the web application's observed filter contract:

- `filtrosVia`: Carreteras cortadas, Tráfico lento, Circulación restringida, Desvíos y embolsamientos, Otras vialidades.
- `filtrosCausa`: Obras, Accidente, Meteorológicos, Restricciones de circulación, Otras incidencias.

The response body is Base64 text whose decoded bytes are XORed with `0x66` to recover JSON. The parser expects a `situationsRecords` array and retains original provider fields in provenance. Unknown causes, subcauses and statuses are not guessed into canonical classifications.

## Processing pipeline

1. An explicitly activated capture schedule enqueues a capture job.
2. `DgtEtrafficConnector` calls the endpoint and stores the exact response bytes as an immutable raw capture.
3. `DgtEtrafficParserV1` validates and decodes the response, validates supported GeoJSON geometry and records unknown classifications as warnings.
4. `normalizeDgtEtrafficCapture` upserts the current event by (source, external ID), appends one history snapshot per raw capture/parser version and records the raw content hash in provenance.
5. The map/API reads normalized `road_events`; a raw capture alone is not a normalized event.

Repeated normalization of the same raw capture is idempotent. Older captures arriving after a newer processed capture are marked ignored instead of overwriting current event state.

## Contract, licensing and timestamp limitations

- This is the endpoint consumed by the DGT eTraffic website, not a separately documented, versioned public API contract. DGT may change request fields, response encoding or schema without notice.
- The Base64/XOR obfuscation is not encryption or authentication.
- The observed `fechaInicio` value has no timezone offset. It is preserved verbatim in provenance; the application does not invent UTC.
- Canonical mappings are conservative: unmapped causes remain `UNKNOWN`; subcauses are retained but are not used to infer a category; unrecognized statuses remain `UNKNOWN`.
- The endpoint's legal terms and the right to store, reuse, commercially exploit or redistribute its data have not been independently confirmed. Public redistribution must remain disabled until DGT's applicable terms and attribution requirements are reviewed.

## Validation status

Unit and PostGIS integration tests use synthetic, explicitly labelled test payloads. They verify the decoder, response structure, malformed fields, GeoJSON validation, immutable raw bytes, idempotent replay, event version history and source isolation.

A real provider capture must be kept separate from synthetic fixtures. A live capture could not be obtained in this environment when DNS resolution for `etraffic.dgt.es` failed; no synthetic fixture is represented as a live DGT response. If an original response is later obtained through an authorized connection, preserve its bytes unchanged and record its retrieval time and SHA-256 before adding it as a clearly labelled real fixture.
