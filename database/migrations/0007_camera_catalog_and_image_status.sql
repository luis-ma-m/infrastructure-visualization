ALTER TABLE traffic_cameras
  ADD COLUMN IF NOT EXISTS catalog_presence_status text NOT NULL DEFAULT 'UNKNOWN'
    CHECK (catalog_presence_status IN ('UNKNOWN','PRESENT','NOT_SEEN')),
  ADD COLUMN IF NOT EXISTS last_seen_in_catalog_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_catalog_processed_at timestamptz,
  ADD COLUMN IF NOT EXISTS image_status text NOT NULL DEFAULT 'UNKNOWN'
    CHECK (image_status IN ('UNKNOWN','AVAILABLE','UNAVAILABLE','ERROR')),
  ADD COLUMN IF NOT EXISTS image_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS image_fetched_at timestamptz,
  ADD COLUMN IF NOT EXISTS image_etag text,
  ADD COLUMN IF NOT EXISTS image_last_modified text,
  ADD COLUMN IF NOT EXISTS image_content_hash text,
  ADD COLUMN IF NOT EXISTS image_content_length bigint CHECK (image_content_length IS NULL OR image_content_length >= 0),
  ADD COLUMN IF NOT EXISTS image_error text;

UPDATE traffic_cameras
SET catalog_presence_status = 'PRESENT',
    last_seen_in_catalog_at = COALESCE(last_seen_in_catalog_at, updated_at),
    last_catalog_processed_at = COALESCE(last_catalog_processed_at, updated_at)
WHERE catalog_presence_status = 'UNKNOWN';

CREATE INDEX IF NOT EXISTS traffic_cameras_catalog_presence_idx
  ON traffic_cameras (source_id, catalog_presence_status, last_seen_in_catalog_at DESC);
CREATE INDEX IF NOT EXISTS traffic_cameras_image_status_idx
  ON traffic_cameras (image_status, image_fetched_at DESC);
