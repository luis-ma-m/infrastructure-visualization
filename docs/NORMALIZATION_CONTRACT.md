# Normalization contract

**Status:** implementation contract for the next ingestion milestone  
**Scope:** versioned transformation of immutable raw captures into canonical road events.

This document is normative for parser implementations. A parser must not change the raw connector contract or mutate captured bytes.

## 1. Pipeline boundary

`DataSourceConnector.fetchLatest()` returns one `RawCapture`: a single provider response, not a list of normalized records. The ingestion service persists its exact `payload` bytes in `raw_records.payload_bytes`, computes SHA-256 over those bytes, and records the source, fetch time, optional provider timestamp, content type and transport metadata.

The parser runs later against a persisted `raw_record_id`. It must never fetch the provider itself. This keeps acquisition, parsing and persistence independently retryable.

## 2. Versioned parser interface

The shared TypeScript contracts are defined in `src/lib/server/parsers/types.ts`. Implementations must satisfy `RawRecordParser<T>` and return a `ParseResult<T>`. The input includes the persisted raw record ID and source identity, as well as the exact payload bytes and capture timestamps.

A parser version is immutable: bug fixes that can change output require a new version. Never silently reinterpret old output under the same version.

## 3. Normalized event contract

Each accepted source item maps to one canonical `RoadEvent` with:

- Stable source identity: `source_id`, provider `external_id` where present, and `raw_record_id`.
- Classification: canonical `category`, optional `subcategory`, and original provider type/code retained in `provenance`.
- Description: title and description without inventing missing values.
- Severity: preserve the provider's original severity/code. Map to a canonical severity only when the mapping is documented; otherwise leave canonical severity unknown and retain the original value.
- Status: map only explicit source semantics to ACTIVE, CLEARED, PLANNED or UNKNOWN. Do not infer CLEARED merely because an event disappears from a later feed.
- Time: keep occurred/published/source-updated/observed/expected-end timestamps distinct. Parse explicit offsets to UTC. Never substitute ingestion time for a source event time.
- Geography: valid PostGIS geometry in SRID 4326. Convert from the source CRS explicitly; validate coordinates and geometry type. GeoJSON coordinate order is longitude, latitude. Preserve the source geometry/CRS in provenance where useful.
- Road matching: `road_segment_id` remains null unless a defensible match exists. Never fabricate a road reference.
- Provenance: source ID, external ID, raw record ID, parser version, original category/severity/status codes, source timestamps, and any transformations or warnings.

Allowed canonical categories are the database enum/check values: ACCIDENT, ROADWORK, ROAD_CLOSURE, OBSTRUCTION, HAZARD, CONGESTION, WEATHER, ROAD_SURFACE, INFRASTRUCTURE_DEFECT and UNKNOWN. Do not classify a traffic incident as a physical infrastructure defect without physical evidence.

## 4. Parse result and failure policy

The parser should return accepted events plus item-level diagnostics, not fail the whole feed because one item is malformed:

```ts
interface ParseResult<T> {
  records: T[];
  rejected: Array<{ sourceItemId?: string; code: string; message: string }>;
  warnings: Array<{ sourceItemId?: string; code: string; message: string }>;
}
```

A structurally invalid document fails the raw record processing attempt and sets `raw_records.processing_status = FAILED`. A valid document is `PROCESSED` even when some individual items are rejected; the corresponding `ingestion_runs.status` is `PARTIAL` when at least one item was rejected, and `SUCCEEDED` when all supported items were handled. Unsupported or intentionally skipped content may be marked `IGNORED` with a reason. Rejected items must be counted and diagnosable. Do not log full payloads or secrets.

## 5. Persistence and history

- `raw_records` is immutable. Parsing reads it; it does not rewrite it.
- `road_events` is the latest canonical projection for a source event, keyed by source and external ID when the provider supplies one.
- Every accepted normalized projection creates an append-only `road_event_history` snapshot containing the complete canonical snapshot and `parser_version`.
- Snapshot idempotency key is `(road_event_id, raw_record_id, parser_version)`. Reprocessing the same capture with the same parser version must not duplicate history. Reprocessing with a new parser version must create a distinct snapshot.
- Never delete previous snapshots when a new parser version changes the result. The current `road_events` row may be updated to the latest accepted projection, but the history remains immutable.
- Items without a stable provider identifier need a deterministic, documented identity strategy. Do not use array position as identity.

## 6. Geometry and quality checks

Before persistence, validate:
1. Geometry is parseable, non-empty and valid.
2. Coordinates fall within legal longitude/latitude bounds after CRS transformation.
3. Geometry is represented in SRID 4326.
4. Event category and status satisfy the canonical constraints.
5. Confidence, if supplied, is between 0 and 1 and has a documented interpretation.
6. Source timestamps are valid and retain their semantic meaning.
7. Every accepted event references its originating raw record and parser version.

Record counts separately: source items observed, accepted, rejected, and history snapshots inserted. A zero-event parse is not automatically a failure; preserve the distinction between an empty provider feed and a parser failure.

## 7. DGT SRTI first implementation

The DGT SRTI parser is implemented in src/lib/server/parsers/dgt-srti-rdf-v1.ts. It follows the published NAP SPARQL model: Situation subjects link to SituationRecord resources; GeoSPARQL WKT is preferred, with WGS84 TPEG point coordinates as a fallback. Current automated fixtures are synthetic and ontology-shaped, not copied from the live feed. Before production activation, inspect a legally usable real raw capture and verify actual RDF structures and CRS values. Keep the source and schedule disabled until that validation and DGT terms review are complete.

The parser must not infer pavement defects from traffic disruption messages. Its output is traffic events only. It maps only a small, explicit set of source classes to canonical categories; unmapped classes and unsupported statuses remain UNKNOWN. It preserves source classes, version, severity, validity and timestamp strings in provenance. It never resolves events merely because they disappear from a later capture.

## 8. Acceptance criteria for the parser milestone

- A persisted raw capture can be parsed without network access.
- Parser version and raw record ID are present on every accepted event and history snapshot.
- Same raw record + same parser version is idempotent.
- Same raw record + newer parser version creates a new history snapshot.
- Invalid items are isolated and counted; malformed documents fail clearly.
- Geometry, timestamps, categories, severity and status are validated and mapped according to explicit rules.
- No raw payload is overwritten and no source facts are fabricated.
- Unit fixtures cover normal, edge and malformed cases.


## 9. DGT eTraffic parser v1

The observed DGT eTraffic endpoint returns a Base64 text response whose decoded bytes are XORed with `0x66` before UTF-8 JSON parsing. The raw capture must remain the original encoded response. Decoding happens only in `dgt-ettraffic-json-v1`, after reloading the persisted raw record.

The parser expects `situationsRecords`. It uses provider `id` as the event external ID and preserves `situationId` as a grouping candidate; uniqueness/stability of those identifiers must be rechecked across captures before any stronger identity guarantee. The source's `nivelServicio` is not canonical severity. The source's timezone-naive `fechaInicio` remains in provenance and is not written into a timezone-aware canonical timestamp. Only explicit `estado` values are mapped; absence from a later response never clears an event.

The initial category mapping is intentionally conservative. Unknown combinations remain `UNKNOWN`; no traffic report is mapped to `INFRASTRUCTURE_DEFECT`. Geometry is accepted only for supported GeoJSON geometry types with finite longitude/latitude coordinates in legal ranges. Unsupported or invalid geometry is retained in provenance and excluded from PostGIS geometry.

## 10. DGT camera catalogue

Camera metadata is not modelled as a `RoadEvent`, `RoadObservation` or `RoadSegment`. It is stored in `traffic_cameras`, keyed by provider camera ID, with its source raw-record reference and point geometry. Camera image URLs are validated against the fixed DGT host and numeric ID path. The current JPEG endpoint is a live/current snapshot only; no historical image capture or retention is implemented.


## 11. Source-consistent event captures

A `road_events` row must reference a `raw_records` row with the same `source_id`. This is enforced by a composite foreign key in migration `0005_source_consistent_event_captures.sql`, not only by application validation. The migration aborts if mismatched existing rows are found.

## 12. Transport metadata is not source update time

HTTP `Last-Modified` and `ETag` are transport metadata. They must not be copied into `raw_records.source_updated_at` unless the provider documents their source-time semantics. Preserve the headers in the raw capture metadata instead.

## 13. Unverified semantic mappings and event disappearance

Do not infer event resolution, clearance or deletion from a record's absence in a later feed capture. Do not map DGT subcauses or road subtypes to canonical categories until their meaning has been validated against real provider records and documented. Unknown values remain in provenance and normalize to `UNKNOWN`.
