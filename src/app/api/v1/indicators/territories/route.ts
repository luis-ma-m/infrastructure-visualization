import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DATASET_ID = /^[a-z0-9][a-z0-9-]{1,79}$/;
const INDICATOR_CODE = /^[a-zA-Z0-9_.-]{1,100}$/;

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const datasetId = params.get("datasetId");
  const indicatorCode = params.get("indicatorCode");
  if (!datasetId || !DATASET_ID.test(datasetId)) {
    return NextResponse.json({ error: "A valid datasetId is required." }, { status: 400 });
  }
  if (!indicatorCode || !INDICATOR_CODE.test(indicatorCode)) {
    return NextResponse.json({ error: "A valid indicatorCode is required." }, { status: 400 });
  }
  const periodEnd = params.get("periodEnd");
  const dimensionKey = params.get("dimensionKey");
  const dimensionValue = params.get("dimensionValue");
  if ((dimensionKey && !/^[a-zA-Z0-9_-]{1,60}$/.test(dimensionKey)) || (dimensionKey && !dimensionValue) || (!dimensionKey && dimensionValue)) {
    return NextResponse.json({ error: "dimensionKey and dimensionValue must be supplied together." }, { status: 400 });
  }
  const year = periodEnd ? Number(periodEnd.slice(0, 4)) : null;
  if (periodEnd && (!/^\d{4}(?:-\d{2}-\d{2})?$/.test(periodEnd) || !Number.isInteger(year))) {
    return NextResponse.json({ error: "periodEnd must be YYYY or YYYY-MM-DD." }, { status: 400 });
  }
  try {
    const values: unknown[] = [datasetId, indicatorCode];
    let yearFilter = "";
    if (dimensionKey && dimensionValue) {
      values.push(dimensionKey, dimensionValue);
      yearFilter += " AND o.dimensions ->> $" + (values.length - 1) + " = $" + values.length;
    }
    if (year) { values.push(year); yearFilter += " AND o.period_year <= $" + values.length; }
    const result = await getPool().query(`
      WITH latest AS (
        SELECT DISTINCT ON (a.code)
          a.code, a.name, a.geometry, o.value, o.unit, o.period_year,
          o.dimensions, d.name AS dataset_name, d.source_name,
          d.source_url, d.license_name
        FROM static_indicator_observations o
        JOIN administrative_areas a ON a.code=o.area_code
        JOIN indicator_datasets d ON d.id=o.dataset_id
        WHERE o.dataset_id=$1 AND o.indicator_code=$2
          AND o.geographic_level='AUTONOMOUS_COMMUNITY'
          AND a.level='AUTONOMOUS_COMMUNITY'
          ${yearFilter}
        ORDER BY a.code, o.period_year DESC
      ), stats AS (
        SELECT min(value) AS min_value, max(value) AS max_value FROM latest
      )
      SELECT latest.code AS "areaCode", latest.name AS "areaName",
        latest.value::float8 AS value,
        CASE WHEN stats.max_value=stats.min_value THEN 0.5
          ELSE ((latest.value-stats.min_value)/NULLIF(stats.max_value-stats.min_value,0))::float8
        END AS "normalizedValue",
        latest.unit, latest.period_year AS year, latest.dimensions,
        latest.dataset_name AS "datasetName", latest.source_name AS "sourceName",
        latest.source_url AS "sourceUrl", latest.license_name AS "licenseName",
        ST_AsGeoJSON(latest.geometry)::json AS geometry
      FROM latest CROSS JOIN stats
    `, values);
    return NextResponse.json({
      type: "FeatureCollection",
      features: result.rows.map((row) => ({
        type: "Feature",
        id: row.areaCode,
        geometry: row.geometry,
        properties: {
          areaCode: row.areaCode, areaName: row.areaName, value: row.value,
          normalizedValue: row.normalizedValue, unit: row.unit, year: row.year,
          dimensions: row.dimensions, datasetName: row.datasetName,
          sourceName: row.sourceName, sourceUrl: row.sourceUrl, licenseName: row.licenseName
        }
      })),
      metadata: {
        datasetId, indicatorCode, geographicLevel: "AUTONOMOUS_COMMUNITY",
        count: result.rowCount ?? 0,
        aggregation: "latest available observation per autonomous community",
        geometrySource: "Eurostat GISCO NUTS 2024 · 1:10M",
        attribution: "Geographical boundaries: Eurostat GISCO, NUTS 2024"
      }
    });
  } catch {
    return NextResponse.json({
      error: "Territorial indicators are unavailable. Apply migrations 0011–0012 and run scripts/import_static_datasets.mjs."
    }, { status: 503 });
  }
}
