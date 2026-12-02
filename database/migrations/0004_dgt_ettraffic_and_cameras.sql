-- DGT eTraffic incidents and traffic cameras are distinct source products.
-- Both remain disabled until an operator explicitly enables them.
INSERT INTO data_sources
(id,name,provider,country_codes,coverage_description,data_categories,format,access_kind,endpoint,authentication_type,license_name,redistribution_allowed,enabled,integration_status)
VALUES
('dgt-ettraffic','DGT eTraffic incidents','Dirección General de Tráfico',ARRAY['ES'],'Spain; coverage follows the DGT eTraffic service',ARRAY['TRAFFIC_EVENT'],'POST/JSON → Base64-XOR encoded JSON','OPEN_DATA','https://etraffic.dgt.es/etrafficWEB/api/cache/getFilteredData','NONE','To be verified',NULL,false,'PLANNED'),
('dgt-cameras','DGT traffic cameras','Dirección General de Tráfico',ARRAY['ES'],'Spain; public DGT camera catalogue',ARRAY['TRAFFIC_CAMERA'],'JSON catalogue + JPEG snapshots','OPEN_DATA','https://www.dgt.es/.content/.assets/json/camaras.json','NONE','To be verified',NULL,false,'PLANNED')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS traffic_cameras (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id text NOT NULL REFERENCES data_sources(id),
  raw_record_id uuid NOT NULL REFERENCES raw_records(id),
  external_id text NOT NULL,
  road_name text,
  kilometer_point numeric(10,3),
  direction text,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  geometry geometry(Point, 4326) NOT NULL,
  province_code text,
  source_date text,
  image_url text NOT NULL,
  image_external_id text NOT NULL,
  source_properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, external_id)
);
CREATE INDEX IF NOT EXISTS traffic_cameras_geometry_idx ON traffic_cameras USING GIST (geometry);
CREATE INDEX IF NOT EXISTS traffic_cameras_road_idx ON traffic_cameras (road_name, kilometer_point);
CREATE INDEX IF NOT EXISTS traffic_cameras_province_idx ON traffic_cameras (province_code);
