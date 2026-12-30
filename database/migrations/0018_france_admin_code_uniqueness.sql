-- National administrative codes are only unique within a country AND level.
-- INSEE region and department codes can legitimately share the same value.
DROP INDEX IF EXISTS administrative_areas_country_national_code_uidx;
CREATE UNIQUE INDEX administrative_areas_country_national_code_uidx
  ON administrative_areas(country_code, level, national_code)
  WHERE national_code IS NOT NULL;
