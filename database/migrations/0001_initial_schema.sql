CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS data_sources (
 id text PRIMARY KEY, name text NOT NULL, provider text NOT NULL,
 country_codes text[] NOT NULL DEFAULT '{}', coverage_description text NOT NULL DEFAULT '',
 data_categories text[] NOT NULL DEFAULT '{}', format text NOT NULL DEFAULT 'UNKNOWN',
 access_kind text NOT NULL CHECK (access_kind IN ('OPEN_DATA','FREE_API','COMMERCIAL_API','RESTRICTED_ACCESS','EXPERIMENTAL')),
 endpoint text, authentication_type text NOT NULL DEFAULT 'NONE', license_name text, license_url text,
 redistribution_allowed boolean, polling_interval_seconds integer CHECK (polling_interval_seconds IS NULL OR polling_interval_seconds > 0),
 enabled boolean NOT NULL DEFAULT false,
 integration_status text NOT NULL DEFAULT 'PLANNED' CHECK (integration_status IN ('PLANNED','ACTIVE','DEGRADED','DISABLED','RESTRICTED','EXPERIMENTAL')),
 last_success_at timestamptz, last_error_at timestamptz, last_error_message text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ingestion_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text NOT NULL REFERENCES data_sources(id),
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 status text NOT NULL CHECK (status IN ('RUNNING','SUCCEEDED','PARTIAL','FAILED')),
 records_fetched integer NOT NULL DEFAULT 0, records_inserted integer NOT NULL DEFAULT 0,
 records_updated integer NOT NULL DEFAULT 0, error_message text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS ingestion_runs_source_started_idx ON ingestion_runs(source_id, started_at DESC);

CREATE TABLE IF NOT EXISTS raw_records (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text NOT NULL REFERENCES data_sources(id),
 ingestion_run_id uuid REFERENCES ingestion_runs(id), external_id text,
 fetched_at timestamptz NOT NULL DEFAULT now(), source_updated_at timestamptz,
 content_hash text NOT NULL, content_type text NOT NULL,
 -- Canonical capture: exact bytes received from the provider, for every media type.
 -- Text/JSON columns are optional parsed projections and never replace the raw bytes.
 payload_bytes bytea NOT NULL, payload_text text, payload_json jsonb,
 CHECK (content_hash = encode(digest(payload_bytes, 'sha256'), 'hex')),
 processing_status text NOT NULL DEFAULT 'PENDING' CHECK (processing_status IN ('PENDING','PROCESSED','FAILED','IGNORED')),
 processing_error text, parser_version text
);
CREATE INDEX IF NOT EXISTS raw_records_source_fetched_idx ON raw_records(source_id, fetched_at DESC);
CREATE INDEX IF NOT EXISTS raw_records_source_hash_idx ON raw_records(source_id, content_hash);
CREATE INDEX IF NOT EXISTS raw_records_pending_idx ON raw_records(processing_status) WHERE processing_status = 'PENDING';

-- Captured bytes and provenance are immutable; only processing metadata may change.
CREATE OR REPLACE FUNCTION protect_raw_record_payload() RETURNS trigger AS $raw$
BEGIN
 IF ROW(OLD.source_id, OLD.external_id, OLD.fetched_at, OLD.source_updated_at,
        OLD.content_hash, OLD.content_type, OLD.payload_bytes, OLD.payload_text, OLD.payload_json)
    IS DISTINCT FROM
    ROW(NEW.source_id, NEW.external_id, NEW.fetched_at, NEW.source_updated_at,
        NEW.content_hash, NEW.content_type, NEW.payload_bytes, NEW.payload_text, NEW.payload_json) THEN
   RAISE EXCEPTION 'Original raw record content and provenance are immutable';
 END IF;
 RETURN NEW;
END;
$raw$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION reject_raw_record_delete() RETURNS trigger AS $raw$
BEGIN
 RAISE EXCEPTION 'Raw records are immutable and cannot be deleted';
END;
$raw$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS raw_records_payload_immutable ON raw_records;
CREATE TRIGGER raw_records_payload_immutable
 BEFORE UPDATE ON raw_records
 FOR EACH ROW EXECUTE FUNCTION protect_raw_record_payload();
DROP TRIGGER IF EXISTS raw_records_delete_immutable ON raw_records;
CREATE TRIGGER raw_records_delete_immutable
 BEFORE DELETE ON raw_records
 FOR EACH ROW EXECUTE FUNCTION reject_raw_record_delete();

CREATE TABLE IF NOT EXISTS road_segments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text NOT NULL REFERENCES data_sources(id),
 external_id text, country_code char(2) NOT NULL, road_name text, road_reference text,
 road_class text, surface_type text, length_meters double precision CHECK (length_meters IS NULL OR length_meters >= 0),
 geometry geometry(LineString, 4326) NOT NULL, properties jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (source_id, external_id)
);
CREATE INDEX IF NOT EXISTS road_segments_geometry_idx ON road_segments USING GIST (geometry);
CREATE INDEX IF NOT EXISTS road_segments_country_idx ON road_segments(country_code);

CREATE TABLE IF NOT EXISTS road_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text NOT NULL REFERENCES data_sources(id),
 raw_record_id uuid NOT NULL REFERENCES raw_records(id), external_id text,
 category text NOT NULL CHECK (category IN ('ACCIDENT','ROADWORK','ROAD_CLOSURE','OBSTRUCTION','HAZARD','CONGESTION','WEATHER','ROAD_SURFACE','INFRASTRUCTURE_DEFECT','UNKNOWN')),
 subcategory text, title text, description text, severity text,
 status text NOT NULL DEFAULT 'UNKNOWN' CHECK (status IN ('ACTIVE','CLEARED','PLANNED','UNKNOWN')),
 geometry geometry(Geometry, 4326), road_segment_id uuid REFERENCES road_segments(id),
 country_code char(2), administrative_area text, occurred_at timestamptz, published_at timestamptz,
 source_updated_at timestamptz, observed_at timestamptz, expected_end_at timestamptz,
 confidence numeric(4,3) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
 parser_version text NOT NULL, provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS road_events_source_external_uidx ON road_events(source_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS road_events_geometry_idx ON road_events USING GIST (geometry);
CREATE INDEX IF NOT EXISTS road_events_observed_idx ON road_events(observed_at DESC);
CREATE INDEX IF NOT EXISTS road_events_category_status_idx ON road_events(category, status);
CREATE INDEX IF NOT EXISTS road_events_segment_idx ON road_events(road_segment_id);

-- Append-only normalized snapshots allow event evolution to be reconstructed
-- without treating the current road_events row as the complete history.
CREATE TABLE IF NOT EXISTS road_event_history (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 road_event_id uuid NOT NULL REFERENCES road_events(id) ON DELETE RESTRICT,
 raw_record_id uuid NOT NULL REFERENCES raw_records(id),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 parser_version text NOT NULL,
 normalized_snapshot jsonb NOT NULL,
 UNIQUE (road_event_id, raw_record_id)
);
CREATE INDEX IF NOT EXISTS road_event_history_event_recorded_idx
 ON road_event_history(road_event_id, recorded_at DESC);

-- Normalized snapshots are append-only; corrections create a new source capture/version.
CREATE OR REPLACE FUNCTION reject_road_event_history_mutation() RETURNS trigger AS $history$
BEGIN
 RAISE EXCEPTION 'Road event history is append-only';
END;
$history$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS road_event_history_immutable ON road_event_history;
CREATE TRIGGER road_event_history_immutable
 BEFORE UPDATE OR DELETE ON road_event_history
 FOR EACH ROW EXECUTE FUNCTION reject_road_event_history_mutation();

CREATE TABLE IF NOT EXISTS road_observations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text NOT NULL REFERENCES data_sources(id),
 raw_record_id uuid NOT NULL REFERENCES raw_records(id), observation_type text NOT NULL,
 value double precision, unit text, geometry geometry(Geometry, 4326),
 road_segment_id uuid REFERENCES road_segments(id), observed_at timestamptz,
 confidence numeric(4,3) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
 provenance jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS road_observations_geometry_idx ON road_observations USING GIST (geometry);
CREATE INDEX IF NOT EXISTS road_observations_observed_idx ON road_observations(observed_at DESC);

CREATE TABLE IF NOT EXISTS event_groups (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), canonical_category text NOT NULL,
 geometry geometry(Geometry, 4326), first_observed_at timestamptz,
 last_observed_at timestamptz, confidence numeric(4,3), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS event_group_members (
 event_group_id uuid NOT NULL REFERENCES event_groups(id) ON DELETE CASCADE,
 road_event_id uuid NOT NULL REFERENCES road_events(id) ON DELETE CASCADE,
 match_method text NOT NULL, match_score numeric(4,3),
 PRIMARY KEY (event_group_id, road_event_id), UNIQUE (road_event_id)
);

INSERT INTO data_sources
(id,name,provider,country_codes,coverage_description,data_categories,format,access_kind,endpoint,authentication_type,license_name,redistribution_allowed,enabled,integration_status)
VALUES
('dgt-srti','DGT SRTI','Dirección General de Tráfico',ARRAY['ES'],'Spain; excludes territories with separate regional providers',ARRAY['TRAFFIC_EVENT'],'RDF/DATEX II','OPEN_DATA','https://infocar.dgt.es/datex2/lod/dgt/incidencias.rdf','NONE','To be verified',NULL,false,'PLANNED'),
('osm','OpenStreetMap','OpenStreetMap contributors',ARRAY[]::text[],'Global',ARRAY['ROAD_NETWORK','ROAD_SEGMENT'],'PBF/Overpass','OPEN_DATA','https://download.geofabrik.de/','NONE','ODbL 1.0',NULL,false,'PLANNED'),
('open-meteo','Open-Meteo','Open-Meteo',ARRAY[]::text[],'Global',ARRAY['WEATHER_OBSERVATION'],'REST/JSON','FREE_API','https://archive-api.open-meteo.com/v1/archive','NONE','Check selected API terms',NULL,false,'PLANNED'),
('sct','SCT','Servei Català de Trànsit',ARRAY['ES'],'Catalonia',ARRAY['TRAFFIC_EVENT'],'DATEX II','OPEN_DATA',NULL,'NONE','To be verified',NULL,false,'PLANNED'),
('trafikoa','Trafikoa','Basque Government',ARRAY['ES'],'Basque Country',ARRAY['TRAFFIC_EVENT'],'DATEX II','OPEN_DATA',NULL,'NONE','To be verified',NULL,false,'PLANNED')
ON CONFLICT (id) DO NOTHING;
