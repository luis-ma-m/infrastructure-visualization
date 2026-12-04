-- Canonical observations from the committed Spanish static XLSX sources.
-- area_code is an administrative code when geographic_level is territorial,
-- and 'ES' for national series. No road-level assignment is inferred.
CREATE TABLE IF NOT EXISTS static_indicator_observations (
  id bigserial PRIMARY KEY,
  dataset_id text NOT NULL REFERENCES indicator_datasets(id),
  indicator_code text NOT NULL,
  geographic_level text NOT NULL CHECK (geographic_level IN ('COUNTRY','AUTONOMOUS_COMMUNITY','NON_ADMINISTRATIVE_AGGREGATE')),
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

-- Provenance metadata is taken from each workbook's Description sheet.
UPDATE indicator_datasets SET
  source_name='Asociación Española de la Carretera (AEC)',
  source_url='https://www.aecarretera.com/sala-de-prensa2/comunicadosn/comunicados-2025/3446-rueda-de-prensa-para-la-presentacion-de-resultados-jueves-3-de-julio-a-las-10-30h'
WHERE id='pavement-deterioration';

UPDATE indicator_datasets SET
  source_name='Ministerio de Transportes y Movilidad Sostenible · Dirección General de Carreteras',
  source_url='https://publicaciones.transportes.gob.es/anuario-estadistico-de-accidentes-en-las-carreteras-del-estado-2024'
WHERE id='road-danger-index';

UPDATE indicator_datasets SET
  source_name='Ministerio de Transportes y Movilidad Sostenible · D. G. de Carreteras, comunidades autónomas, diputaciones y cabildos'
WHERE id IN ('network-length-ownership','high-capacity-network');

UPDATE indicator_datasets SET
  source_name='Dirección General de Tráfico (DGT)',
  source_url='https://www.dgt.es/export/sites/web-DGT/.galleries/downloads/dgt-en-cifras/publicaciones/Series-Historicas-Anuario-Accidentes/Series-Historicas-Anuario-Accidentes-2024.xlsx'
WHERE id='road-safety-outcomes';

UPDATE indicator_datasets SET
  source_name='Asociación Española de la Carretera (AEC)',
  source_url='https://www.aecarretera.com/comunicados/NP%20Auditoria%20estado%20carreteras%20AEC%202025_DEF_con%20QR_03%2007%2025.pdf'
WHERE id='investment-needs';

UPDATE indicator_datasets SET
  source_name='Ministerio de Transportes y Movilidad Sostenible · Dirección General de Carreteras'
WHERE id='traffic-by-road-type';

UPDATE indicator_datasets SET
  source_name='Observatorio del Transporte y la Logística en España (OTLE) · Ministerio de Transportes y Movilidad Sostenible',
  source_url='https://cdnfomento.blob.core.windows.net/portal-web-otle/media/document/INFORME_OTLE_2025.pdf'
WHERE id='domestic-passenger-transport';
