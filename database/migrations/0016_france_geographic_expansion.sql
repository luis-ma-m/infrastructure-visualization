-- France geographic expansion: country-aware administrative geography,
-- section-level infrastructure observations, and public source registry.
-- Existing Spanish enum values and data remain unchanged.

ALTER TABLE administrative_areas DROP CONSTRAINT IF EXISTS administrative_areas_level_check;
ALTER TABLE administrative_areas ADD CONSTRAINT administrative_areas_level_check
  CHECK (level IN ('COUNTRY','AUTONOMOUS_COMMUNITY','AUTONOMOUS_CITY','PROVINCE','REGION','DEPARTMENT','COMMUNE'));

ALTER TABLE administrative_areas ADD COLUMN IF NOT EXISTS country_code char(2) NOT NULL DEFAULT 'ES';
ALTER TABLE administrative_areas ADD COLUMN IF NOT EXISTS national_code text;
CREATE UNIQUE INDEX IF NOT EXISTS administrative_areas_country_national_code_uidx
  ON administrative_areas(country_code, level, national_code) WHERE national_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS administrative_areas_country_level_idx
  ON administrative_areas(country_code, level);

-- A line-section observation is not an area-level indicator and must retain
-- its own geometry, survey year, direction and linear-reference provenance.
CREATE TABLE IF NOT EXISTS road_section_conditions (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL REFERENCES data_sources(id),
  external_id text NOT NULL,
  country_code char(2) NOT NULL,
  road_reference text,
  department_code text,
  concessioned boolean,
  side text,
  start_pr text,
  end_pr text,
  survey_year integer NOT NULL CHECK (survey_year BETWEEN 1900 AND 2200),
  condition_class text NOT NULL,
  surface_type text,
  length_meters double precision CHECK (length_meters IS NULL OR length_meters >= 0),
  geometry geometry(LineString,4326),
  source_crs text,
  source_vintage text,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_hash text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_id, external_id, survey_year, source_hash)
);
CREATE INDEX IF NOT EXISTS road_section_conditions_geometry_idx
 ON road_section_conditions USING GIST(geometry);
CREATE INDEX IF NOT EXISTS road_section_conditions_country_year_idx
 ON road_section_conditions(country_code,survey_year,condition_class);

CREATE TABLE IF NOT EXISTS historical_road_crashes (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL REFERENCES data_sources(id),
  external_id text NOT NULL,
  country_code char(2) NOT NULL,
  crash_date timestamptz,
  department_code text,
  commune_code text,
  road_reference text,
  location_precision text NOT NULL DEFAULT 'UNKNOWN'
    CHECK(location_precision IN ('EXACT_GPS','ROAD_REFERENCE','ADDRESS','COMMUNE','UNKNOWN')),
  geometry geometry(Point,4326),
  fatalities integer CHECK(fatalities IS NULL OR fatalities >= 0),
  injured_hospitalized integer CHECK(injured_hospitalized IS NULL OR injured_hospitalized >= 0),
  injured_light integer CHECK(injured_light IS NULL OR injured_light >= 0),
  source_year integer NOT NULL CHECK(source_year BETWEEN 1900 AND 2200),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_hash text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_id,external_id,source_year,source_hash)
);
CREATE INDEX IF NOT EXISTS historical_road_crashes_geometry_idx
 ON historical_road_crashes USING GIST(geometry);
CREATE INDEX IF NOT EXISTS historical_road_crashes_country_date_idx
 ON historical_road_crashes(country_code,crash_date);

CREATE TABLE IF NOT EXISTS source_coverage (
  id bigserial PRIMARY KEY,
  source_id text NOT NULL REFERENCES data_sources(id),
  country_code char(2) NOT NULL,
  coverage_type text NOT NULL CHECK(coverage_type IN ('NATIONAL','REGIONAL','NETWORK','CUSTOM')),
  coverage_description text NOT NULL,
  geometry geometry(MultiPolygon,4326),
  valid_from date,
  valid_to date,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE(source_id,country_code,coverage_type,coverage_description)
);
CREATE INDEX IF NOT EXISTS source_coverage_geometry_idx ON source_coverage USING GIST(geometry);

INSERT INTO data_sources
(id,name,provider,country_codes,coverage_description,data_categories,format,access_kind,endpoint,authentication_type,license_name,license_url,redistribution_allowed,polling_interval_seconds,enabled,integration_status)
VALUES
('fr-bison-fute-dir-events','Bison Futé DIR road events','DGITM / Bison Futé',ARRAY['FR'],'Non-conceded national road network managed by DIR; not all local or concessioned roads',ARRAY['TRAFFIC_EVENT'],'DATEX II XML','OPEN_DATA','https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/Evenementiel-DIR/grt/RRN/','NONE','Licence ouverte / opendata.fr','https://www.bison-fute.gouv.fr/donnees-sur-le-rrn.html',true,120,false,'PLANNED'),
('fr-bison-fute-qtv-dir','Bison Futé QTV-DIR traffic measurements','DGITM / Bison Futé',ARRAY['FR'],'DIR sensor network on non-conceded RRN',ARRAY['TRAFFIC_OBSERVATION'],'XML + CSV','OPEN_DATA','https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/QTV-DIR/','NONE','Licence ouverte / opendata.fr','https://www.bison-fute.gouv.fr/donnees-sur-le-rrn.html',true,360,false,'PLANNED'),
('fr-bison-fute-traficolor-dir','Bison Futé Traficolor DIR traffic states','DGITM / Bison Futé',ARRAY['FR'],'Regional/urban DIR sub-networks; coverage varies by subfeed',ARRAY['TRAFFIC_OBSERVATION'],'DATEX II XML','OPEN_DATA','https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/TRAFICOLOR-DIR/','NONE','Licence ouverte / opendata.fr','https://www.bison-fute.gouv.fr/donnees-sur-le-rrn.html',true,120,false,'PLANNED'),
('fr-dialog-regulations','DiaLog public traffic regulations export','DGITM / DiaLog',ARRAY['FR'],'Authorities and regulations contributed to DiaLog; incomplete national coverage',ARRAY['TRAFFIC_REGULATION'],'DATEX II XML','OPEN_DATA','https://dialog.beta.gouv.fr/api/regulations/datex.xml','NONE','See dataset metadata','https://dialog.beta.gouv.fr/api/doc',NULL,3600,false,'PLANNED'),
('fr-rrn-network','French national road network','DGITM',ARRAY['FR'],'Réseau routier national; concessioned and non-concessioned sections',ARRAY['ROAD_NETWORK'],'CSV / SHAPEFILE','OPEN_DATA','https://www.data.gouv.fr/datasets/liaisons-du-reseau-routier-national','NONE','Licence Ouverte 2.0','https://www.etalab.gouv.fr/licence-ouverte-open-licence/',true,NULL,false,'PLANNED'),
('fr-rrn-benchmarking','French RRN linear reference markers','DGITM',ARRAY['FR'],'RRN PR markers; linear referencing, not a complete road network',ARRAY['ROAD_REFERENCE'],'CSV','OPEN_DATA','https://www.data.gouv.fr/datasets/bornage-du-reseau-routier-national','NONE','Licence Ouverte 2.0','https://www.etalab.gouv.fr/licence-ouverte-open-licence/',true,NULL,false,'PLANNED'),
('fr-osm-roads','OpenStreetMap France road extract','OpenStreetMap contributors',ARRAY['FR'],'Metropolitan France extract; ODbL obligations apply',ARRAY['ROAD_NETWORK'],'PBF / WFS','OPEN_DATA','https://www.data.gouv.fr/datasets/reseau-routier-dans-openstreetmap','NONE','ODbL 1.0','https://opendatacommons.org/licenses/odbl/',NULL,NULL,false,'PLANNED'),
('fr-ign-bd-topo','IGN BD TOPO','IGN',ARRAY['FR'],'France coverage according to each edition',ARRAY['ROAD_NETWORK','TRANSPORT_INFRASTRUCTURE'],'SHAPEFILE / GPKG','OPEN_DATA','https://www.data.gouv.fr/datasets/bd-topo-r','NONE','Licence Ouverte 2.0','https://www.etalab.gouv.fr/licence-ouverte-open-licence/',true,NULL,false,'PLANNED'),
('fr-admin-boundaries','IGN API Carto administrative boundaries','IGN',ARRAY['FR'],'French regions, departments and communes',ARRAY['ADMINISTRATIVE_BOUNDARIES'],'GeoJSON','FREE_API','https://apicarto.ign.fr/api/limites-administratives','NONE','Open API; source terms apply','https://apicarto.ign.fr/api/doc/limites-administratives',true,86400,false,'PLANNED'),
('fr-onisr-baac','ONISR BAAC historical crashes','ONISR / Ministry of Interior',ARRAY['FR'],'Metropolitan France; overseas coverage varies by year',ARRAY['HISTORICAL_CRASHES'],'CSV','OPEN_DATA','https://www.data.gouv.fr/datasets/bases-de-donnees-annuelles-des-accidents-corporels-de-la-circulation-routiere-annees-de-2005-a-2025','NONE','Licence Ouverte 2.0','https://www.etalab.gouv.fr/licence-ouverte-open-licence/',true,NULL,false,'PLANNED'),
('fr-rrn-tmja','TMJA annual traffic on RRN','DGITM',ARRAY['FR'],'RRN section-level annual traffic; vintage and network scope vary by file',ARRAY['TRAFFIC_OBSERVATION'],'CSV / SHAPEFILE','OPEN_DATA','https://www.data.gouv.fr/datasets/trafic-moyen-journalier-annuel-sur-le-reseau-routier-national','NONE','Licence Ouverte 2.0','https://www.etalab.gouv.fr/licence-ouverte-open-licence/',true,NULL,false,'PLANNED'),
('fr-rrn-iqrn','IQRN pavement condition classes','DGITM',ARRAY['FR'],'Non-conceded RRN only; available survey years 2019-2022 in current resources',ARRAY['PAVEMENT_CONDITION'],'SHAPEFILE','OPEN_DATA','https://www.data.gouv.fr/datasets/classes-detat-des-chaussees-du-reseau-routier-national-non-concede-a-partir-de-2019','NONE','Licence Ouverte 2.0','https://www.etalab.gouv.fr/licence-ouverte-open-licence/',true,NULL,false,'PLANNED')
ON CONFLICT(id) DO UPDATE SET
 name=EXCLUDED.name,provider=EXCLUDED.provider,country_codes=EXCLUDED.country_codes,
 coverage_description=EXCLUDED.coverage_description,data_categories=EXCLUDED.data_categories,
 format=EXCLUDED.format,access_kind=EXCLUDED.access_kind,endpoint=EXCLUDED.endpoint,
 authentication_type='NONE',license_name=EXCLUDED.license_name,license_url=EXCLUDED.license_url,
 redistribution_allowed=EXCLUDED.redistribution_allowed,polling_interval_seconds=EXCLUDED.polling_interval_seconds,
 updated_at=now();

INSERT INTO source_process_schedules(source_id,process_type,enabled,interval_seconds,max_attempts,request_timeout_ms)
VALUES
 ('fr-bison-fute-dir-events','CAPTURE',false,120,5,60000),
 ('fr-bison-fute-qtv-dir','CAPTURE',false,360,5,60000),
 ('fr-bison-fute-traficolor-dir','CAPTURE',false,120,5,60000),
 ('fr-dialog-regulations','CAPTURE',false,3600,5,60000),
 ('fr-admin-boundaries','CAPTURE',false,86400,5,120000)
ON CONFLICT(source_id,process_type) DO NOTHING;
