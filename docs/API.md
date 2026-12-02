# Query API

All endpoints are read-only and use persisted PostgreSQL/PostGIS data. They return HTTP 503 when the database or initial migration is unavailable. An empty successful response means that no matching records are stored; it does not mean the road network has no problems.

## Road events

`GET /api/v1/events`

Optional query parameters:

| Parameter | Meaning |
|---|---|
| `bbox` | WGS84 `west,south,east,north`; antimeridian-crossing boxes are supported |
| `country` | ISO 3166-1 alpha-2 country code |
| `sourceId` | Registered source identifier |
| `category` | Canonical event category |
| `status` | `ACTIVE`, `CLEARED`, `PLANNED`, or `UNKNOWN` |
| `from`, `to` | ISO date/time bounds against provider event timestamps (observed, published, occurred); missing provider dates remain missing |
| `limit`, `offset` | Pagination; limit is capped at 1,000 |

Responses include normalized fields, source identity, raw-record reference, content hash, parser version, raw processing status, provenance, source timestamps, capture time, ingestion time and original GeoJSON geometry. Representative map coordinates are calculated using PostGIS `ST_PointOnSurface`. `fetchedAt` is the platform capture time and is never substituted for `observedAt`.

The `dataStatus` object distinguishes queryable normalized records from captured, processed, pending and failed raw captures. A processed capture with zero accepted events is not a positive road-safety signal.

## Road segments

`GET /api/v1/road-segments?bbox=west,south,east,north`

A bounding box is mandatory. Optional parameters are `country`, `roadClass`, and `limit` (maximum 10,000). The response is a GeoJSON FeatureCollection. `truncated: true` means the result reached the configured limit; it must not be interpreted as complete coverage.

## Analytics overview

`GET /api/v1/analytics/overview`

Optional `country` filters event, road-segment and source counts. Coverage is deliberately returned as `NOT_COMPUTED` until a defensible source-coverage model exists.

## Data semantics

- Event categories remain distinct; traffic hazards and weather are not reclassified as physical infrastructure defects.
- Provider timestamps remain nullable. `ingestedAt` and `fetchedAt` are separate platform timestamps.
- The API is read-only. Source activation, connector credentials and ingestion scheduling are not exposed through these endpoints.
- The map requests event and road-segment data for the current viewport.
- A successful empty query never triggers a demo fallback. Database errors remain HTTP 503.
