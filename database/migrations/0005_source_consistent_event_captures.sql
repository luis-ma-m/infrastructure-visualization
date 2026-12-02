-- An event's source and its raw capture's source must always match.
-- Abort rather than silently accepting pre-existing cross-source references.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM road_events AS event
    JOIN raw_records AS raw ON raw.id = event.raw_record_id
    WHERE event.source_id <> raw.source_id
  ) THEN
    RAISE EXCEPTION 'Cannot add source-consistent event capture constraint: mismatched road_events/raw_records sources already exist';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS raw_records_source_id_id_uidx
  ON raw_records (source_id, id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'road_events_source_raw_same_source_fkey'
      AND conrelid = 'road_events'::regclass
  ) THEN
    ALTER TABLE road_events
      ADD CONSTRAINT road_events_source_raw_same_source_fkey
      FOREIGN KEY (source_id, raw_record_id)
      REFERENCES raw_records (source_id, id)
      ON UPDATE RESTRICT
      ON DELETE RESTRICT;
  END IF;
END;
$$;
