-- Canonical observations from the committed Spanish static XLSX sources.
-- area_code is an administrative code when geographic_level is territorial,
-- and 'ES' for national series. No road-level assignment is inferred.
CREATE TABLE IF NOT EXISTS static_indicator_observations (
  id bigserial PRIMARY KEY,
  dataset_id text NOT NULL REFERENCES indicator_datasets(id),
  indicator_code text NOT NULL,
  geographic_level text NOT NULL CHECK (geographic_level IN ('COUNTRY','AUTONOMOUS_COMMUNITY')),
  area_code text NOT NULL,
  area_name text NOT NULL,
  period_year integer NOT NULL CHECK (period_year BETWEEN 1900 AND 2200),
  value numeric NOT NULL,
  unit text NOT NULL,
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_row_reference text,
  source_sha256 text NOT NULL,
  parser_version text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dataset_id, indicator_code, geographic_level, area_code,
          period_year, dimensions, source_sha256)
);
CREATE INDEX IF NOT EXISTS static_indicator_observations_series_idx
  ON static_indicator_observations(dataset_id, indicator_code, geographic_level,
                                   area_code, period_year);
CREATE INDEX IF NOT EXISTS static_indicator_observations_dimensions_idx
  ON static_indicator_observations USING GIN(dimensions);
CREATE INDEX IF NOT EXISTS static_indicator_observations_year_idx
  ON static_indicator_observations(period_year DESC);
