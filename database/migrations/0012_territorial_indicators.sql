-- Static national datasets are distinct from live road events and observations.
-- Administrative polygons provide the geography for low-zoom thematic aggregation.
CREATE TABLE IF NOT EXISTS indicator_datasets (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  source_name text NOT NULL DEFAULT 'Unknown',
  source_url text,
  license_name text,
  license_url text,
  source_file_path text NOT NULL,
  source_sha256 text,
  parser_version text,
  coverage_start date,
  coverage_end date,
  geographic_level text,
  unit text,
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','AUDITED','IMPORTED','PARTIAL','FAILED')),
  imported_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS administrative_areas (
  code text PRIMARY KEY,
  name text NOT NULL,
  level text NOT NULL CHECK (level IN ('COUNTRY','AUTONOMOUS_COMMUNITY','AUTONOMOUS_CITY','PROVINCE')),
  parent_code text REFERENCES administrative_areas(code),
  geometry geometry(MultiPolygon, 4326) NOT NULL,
  source_name text NOT NULL,
  source_version text,
  source_license text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS administrative_areas_geometry_idx
  ON administrative_areas USING GIST (geometry);
CREATE INDEX IF NOT EXISTS administrative_areas_level_idx
  ON administrative_areas(level, parent_code);

CREATE TABLE IF NOT EXISTS territorial_indicators (
  id bigserial PRIMARY KEY,
  dataset_id text NOT NULL REFERENCES indicator_datasets(id),
  indicator_code text NOT NULL,
  administrative_area_code text NOT NULL REFERENCES administrative_areas(code),
  period_start date,
  period_end date,
  value numeric NOT NULL,
  unit text,
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_row_reference text,
  source_sha256 text NOT NULL,
  parser_version text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dataset_id, indicator_code, administrative_area_code,
          period_start, period_end, dimensions, source_sha256)
);
CREATE INDEX IF NOT EXISTS territorial_indicators_lookup_idx
  ON territorial_indicators(dataset_id, indicator_code, administrative_area_code,
                            period_end DESC);
CREATE INDEX IF NOT EXISTS territorial_indicators_dimensions_idx
  ON territorial_indicators USING GIN(dimensions);

CREATE TABLE IF NOT EXISTS static_dataset_import_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id text NOT NULL REFERENCES indicator_datasets(id),
  source_sha256 text NOT NULL,
  parser_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('RUNNING','SUCCEEDED','PARTIAL','FAILED')),
  rows_read integer NOT NULL DEFAULT 0,
  rows_imported integer NOT NULL DEFAULT 0,
  rows_rejected integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS static_dataset_import_runs_dataset_idx
  ON static_dataset_import_runs(dataset_id, started_at DESC);

INSERT INTO indicator_datasets
  (id,name,description,source_file_path)
VALUES
  ('pavement-deterioration','Deterioro del pavimento por gravedad territorial','Indicadores territoriales de deterioro del pavimento.','database/migrations/static_data/ES/Deterioro_pavimento_gravedad_territorial.xlsx'),
  ('road-danger-index','Índice de peligrosidad RCE','Índice de peligrosidad de la Red de Carreteras del Estado.','database/migrations/static_data/ES/Indice_peligrosidad_RCE.xlsx'),
  ('network-length-ownership','Longitud de red por titularidad','Longitud de la red viaria desglosada por titularidad.','database/migrations/static_data/ES/Longitud_red_por_titularidad.xlsx'),
  ('road-safety-outcomes','Mortalidad y lesiones graves en España','Indicadores de mortalidad y lesiones graves.','database/migrations/static_data/ES/Mortalidad_lesiones_graves_Espana.xlsx'),
  ('investment-needs','Necesidades de inversión y campañas históricas','Necesidades de inversión y campañas históricas.','database/migrations/static_data/ES/Necesidades_inversion_campanas_historicas.xlsx'),
  ('high-capacity-network','Red de gran capacidad por comunidad autónoma','Extensión de la red de gran capacidad por comunidad autónoma.','database/migrations/static_data/ES/Red_gran_capacidad_por_comunidad.xlsx'),
  ('traffic-by-road-type','Tráfico por tipo de carretera','Tráfico desglosado por tipo de carretera.','database/migrations/static_data/ES/Trafico_por_tipo_de_carretera.xlsx'),
  ('domestic-passenger-transport','Transporte interior de viajeros','Transporte interior de viajeros.','database/migrations/static_data/ES/Transporte_interior_viajeros.xlsx')
ON CONFLICT (id) DO NOTHING;
