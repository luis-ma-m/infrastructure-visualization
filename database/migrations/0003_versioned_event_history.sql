-- A raw capture may be reprocessed by a newer parser version.
-- Keep each (event, raw capture, parser version) snapshot independently auditable.
ALTER TABLE road_event_history
  DROP CONSTRAINT IF EXISTS road_event_history_road_event_id_raw_record_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS road_event_history_event_raw_parser_uidx
  ON road_event_history (road_event_id, raw_record_id, parser_version);
