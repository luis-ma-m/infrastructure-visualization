# DGT eTraffic incident source

## Primary source

New DGT road incidents are ingested from the same JSON endpoint used by the public eTraffic web application:

`POST https://etraffic.dgt.es/etrafficWEB/api/cache/getFilteredData`

The connector sends the web application's filter contract:

- `filtrosVia`: Carreteras cortadas, Tráfico lento, Circulación restringida, Desvíos y embolsamientos, Otras vialidades.
- `filtrosCausa`: Obras, Accidente, Meteorológicos, Restricciones de circulación, Otras incidencias.

The response body is Base64 text whose decoded bytes are XORed with `0x66` (the character `f`) to recover the JSON document. The parser expects its `situationsRecords` array and preserves the original provider fields in provenance.

## Pipeline

1. `DgtEtrafficConnector` fetches the provider response and persists the exact bytes as an immutable raw capture.
2. `DgtEtrafficParserV1` decodes and validates the response, parses each situation and its GeoJSON geometry, and records unmapped classifications as warnings rather than guessing.
3. The normalization endpoint upserts `road_events` and inserts idempotent `road_event_history` snapshots.
4. The worker retries capture and normalization jobs through the durable queue.

The scheduler migration makes eTraffic the active DGT incident source and polls every 300 seconds. The RDF/SRTI source is disabled for new captures. Its parser and old captures are retained only to avoid breaking historical audit/replay.

## Important limitations

- This is the endpoint consumed by the DGT eTraffic website, not a separately documented, versioned public API contract. DGT may change the request or response without notice.
- The response obfuscation is not encryption or authentication.
- `fechaInicio` is timezone-naive in the observed response. The parser preserves it verbatim and does not invent a UTC offset.
- Category mappings are deliberately conservative. Unmapped causes remain `UNKNOWN` with their original values in provenance.
- The DGT redistribution/licensing conditions must be confirmed before exposing or redistributing the resulting dataset publicly.

## Validation

Unit tests cover the Base64-XOR decoder, response envelope, identifiers, classification, timestamps, GeoJSON geometry and malformed payload handling. A live provider smoke test is separate from CI and must be run from an environment with network access to `etraffic.dgt.es`.
