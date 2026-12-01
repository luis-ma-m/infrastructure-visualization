-- DGT SRTI metadata verified against the National Access Point catalogue.
-- Keep redistribution_allowed NULL: the catalogue lists CC BY, but the
-- exact version and DGT legal terms must be reviewed before commercial use.
UPDATE data_sources
SET
  license_name = 'Creative Commons Attribution (version not specified by NAP)',
  license_url = 'https://www.opendefinition.org/licenses/cc-by',
  polling_interval_seconds = 300,
  updated_at = now()
WHERE id = 'dgt-srti'
  AND license_name = 'To be verified';
