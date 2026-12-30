-- Durable French road-reference markers. Source X/Y are Lambert-93 and are
-- retained alongside explicitly transformed WGS84 point geometry.
CREATE TABLE IF NOT EXISTS road_reference_markers (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL REFERENCES data_sources(id),
  external_id text NOT NULL,
  country_code char(2) NOT NULL DEFAULT 'FR',
  road_reference text NOT NULL,
  department_code text,
  concessioned boolean,
  pr numeric,
  abscissa_meters numeric,
  abs_pr_flag boolean,
  cumulative_abscissa_meters numeric,
  side text,
  x_lambert93 double precision NOT NULL,
  y_lambert93 double precision NOT NULL,
  z_lambert93 double precision,
  geometry geometry(Point,4326) NOT NULL,
  source_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_vintage text NOT NULL,
  source_hash text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_id,external_id,source_vintage)
);
CREATE INDEX IF NOT EXISTS road_reference_markers_geometry_idx ON road_reference_markers USING GIST(geometry);
CREATE INDEX IF NOT EXISTS road_reference_markers_route_idx ON road_reference_markers(country_code,road_reference,department_code,concessioned,side,pr);
CREATE INDEX IF NOT EXISTS road_reference_markers_external_idx ON road_reference_markers(source_id,external_id);
INSERT INTO source_process_schedules(source_id,process_type,enabled,interval_seconds,max_attempts,request_timeout_ms)
VALUES ('fr-rrn-network','CAPTURE',false,86400,5,300000),
       ('fr-rrn-benchmarking','CAPTURE',false,86400,5,120000),
       ('fr-osm-roads','CAPTURE',false,86400,5,300000)
ON CONFLICT(source_id,process_type) DO NOTHING;

COMMENT ON COLUMN road_reference_markers.abs_pr_flag IS 'Provider Abs PR flag retained as boolean when published as Vrai/Faux; never coerced to numeric metres.';
COMMENT ON COLUMN road_reference_markers.cumulative_abscissa_meters IS 'Provider Abs cumulée value, retained separately from any numeric offset from the PR.';
COMMENT ON COLUMN road_reference_markers.source_attributes IS 'Original CSV row attributes retained verbatim as JSONB for audit and future schema interpretation.';
