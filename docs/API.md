# Query API

All endpoints are read-only and use the persisted PostgreSQL/PostGIS data. They return HTTP 503 when the database or initial migration is unavailable. An empty successful response means that no matching records are stored; it does not mean the road network has no problems.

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
| `from`, `to` | ISO date/time bounds against the first available source event timestamp (observed, published, occurred) |
| `limit`, `offset` | Pagination; limit is capped at 1,000 |

Responses include normalized fields, source identity, raw-record reference, parser version, provenance, source timestamps, ingestion timestamp and geometry. Geometry is returned as GeoJSON. Point coordinates used by the map are calculated with PostGIS `ST_PointOnSurface`; the original geometry is retained in the response.

## Road segments

`GET /api/v1/road-segments?bbox=west,south,east,north`

A bounding box is mandatory to prevent unbounded network queries. Optional parameters are `country`, `roadClass`, and `limit` (maximum 10,000). The response is a GeoJSON FeatureCollection. `truncated: true` means the result reached the configured limit; it must not be interpreted as complete coverage.

## Analytics overview

`GET /api/v1/analytics/overview`

Optional `country` filters event, road-segment and source counts. The response includes total/active/cleared events, events by category and source, road-segment count, and latest raw capture timestamp.

Coverage is deliberately returned as `NOT_COMPUTED` until a defensible source-coverage model exists. Event density per kilometre, recurrence and inspection priority are not inferred from incomplete data.

## Data semantics

- Event categories are kept distinct; traffic hazards and weather are not reclassified as physical infrastructure defects.
- Provider timestamps remain nullable. `ingestedAt` is a separate platform timestamp and is never substituted for a missing observation time.
- The API is read-only. Source activation, connector credentials and ingestion scheduling are not exposed through these endpoints.
- The map requests event and road-segment data for the current viewport. A capped road-segment result is explicitly identified.
- If the database API is unavailable, the UI can fall back to clearly labelled illustrative preview data. A successful empty database query never triggers the demo fallback.
