-- PROCESSING distinguishes a persisted raw capture from a completed normalization.
ALTER TABLE data_sources DROP CONSTRAINT IF EXISTS data_sources_integration_status_check;
ALTER TABLE data_sources ADD CONSTRAINT data_sources_integration_status_check
  CHECK (integration_status IN ('PLANNED','PROCESSING','ACTIVE','DEGRADED','DISABLED','RESTRICTED','EXPERIMENTAL'));
