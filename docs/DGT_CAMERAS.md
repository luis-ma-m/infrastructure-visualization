# DGT camera catalogue and image refresh

## Catalogue source

The current primary catalogue remains the existing DGT JSON endpoint:

`https://www.dgt.es/.content/.assets/json/camaras.json`

It is captured as immutable raw bytes, hashed with SHA-256 and normalized with the versioned `dgt-camera-catalog-v1` parser. The capture schedule is seeded at 3,600 seconds (hourly), but disabled by default.

The National Access Point also publishes a separate DGT DATEX II v3.7 camera/device catalogue. Its profile documents standardized device type, device ID/version, last update of device information, road information, point coordinates, kilometre point, province and direction. It is not substituted for the current JSON contract in this change: the fields and identifiers need a record-level comparison before migration.

References:
- [DGT JSON catalogue](https://www.dgt.es/.content/.assets/json/camaras.json)
- [NAP DGT cameras DATEX2 v3.7 dataset](https://nap.dgt.es/es/dataset/camaras-dgt-datex2-v3-7)
- [NAP DGT DevicePublication profile](https://nap.dgt.es/datex2/v3/dgt/DevicePublication/DATEX2%20-%20DGT%20%28Spain%29%20DevicePublication%20Profile.pdf)

## Catalogue normalization

- Each capture remains an independent immutable `raw_records` row, even when its SHA-256 matches a previous capture.
- The parser rejects empty catalogues, duplicate IDs, invalid coordinates and image URLs outside the fixed DGT JPEG host/path.
- Accepted records upsert by the stable DGT external camera ID.
- Missing cameras are marked `NOT_SEEN` only when the capture's ingestion metadata carries an explicit trusted `catalogueComplete: true` marker and every item was accepted.
- The current DGT JSON connector does not set that marker because this endpoint exposes no verified total count or completeness manifest. Therefore, current live captures never infer absence, even when the returned subset is non-empty and every returned item is valid.
- Partial parses, duplicate IDs and invalid items never infer absence. An empty catalogue is a failed parse, not a mass camera disappearance. Rows are never deleted.
- If the image identifier or image URL changes, image metadata is invalidated.

## Image retrieval and caching

Images are fetched only when the map/client requests an individual camera image (normally when a user opens a camera detail). The application does not prefetch every camera frame.

- Fixed upstream host and numeric image path; redirects are rejected.
- 12-second timeout and 8 MiB response limit.
- JPEG content type is required.
- SHA-256, ETag, Last-Modified, content length and fetch/check timestamps are stored as metadata. Image bytes are not stored in Postgres.
- Browser conditional requests with a matching ETag are answered with 304 while metadata is fresh.
- Upstream requests use stored ETag/Last-Modified validators. If upstream returns 304 but the requesting client has no cached entity, the proxy retries unconditionally because the database stores metadata, not image bytes.
- Successful responses are cached by the CDN for 60 seconds with 120 seconds stale-while-revalidate.
- 404 is recorded as `UNAVAILABLE`; timeout, invalid content and other upstream failures are recorded as `ERROR`.
- `image_fetched_at` is the time the platform received a full image body. `image_checked_at` is the last time the platform checked the image. They are not interchangeable.

## API and UI

`GET /api/v1/cameras` includes catalogue presence, last-seen time, image status, last image receipt, image age and latest catalogue capture/processing timestamps.

`GET /api/v1/cameras/{cameraId}/image` returns the JPEG with cache validators and freshness headers.

The camera detail panel shows catalogue presence, last-seen time, image availability, last received image and its age. `NOT_SEEN` is a temporary catalogue-presence state, not a deletion.

## Licensing and activation

The NAP DATEX II camera dataset lists Creative Commons Attribution. This does not by itself prove that the separate JSON catalogue and JPEG image endpoint have identical storage/redistribution terms. Their exact terms must be confirmed with DGT before public redistribution or production activation.

The `dgt-cameras` source and its hourly schedule remain disabled by default. The migration does not enable them.


## Image freshness semantics

Image freshness is demand-driven, not continuously monitored. The platform only checks an upstream camera image when a client requests that camera's image (or when a cache revalidation triggers such a request). Between requests, the platform cannot know whether the upstream image has changed. `image_fetched_at` is the last full image-body receipt; `image_checked_at` is the last successful upstream check, including a conditional 304. Neither guarantees that the image is live at the instant a user opens the map.


## Fixture provenance

The repository deliberately contains synthetic camera catalogue fixtures only. No raw live DGT catalogue response has been committed: reuse, storage and redistribution conditions for the current JSON endpoint have not yet been confirmed. A live capture may be added only after those terms are verified and recorded with its source URL, capture time and licence evidence.
