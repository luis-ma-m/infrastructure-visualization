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
  const level = params.get("level") ?? "AUTONOMOUS_COMMUNITY";

  if (!datasetId || !DATASET_ID.test(datasetId)) {
    return NextResponse.json({ error: "A valid datasetId is required." }, { status: 400 });
  }
  if (!indicatorCode || !INDICATOR_CODE.test(indicatorCode)) {
    return NextResponse.json({ error: "A valid indicatorCode is required." }, { status: 400 });
  }
  if (!["AUTONOMOUS_COMMUNITY", "PROVINCE"].includes(level)) {
    return NextResponse.json({ error: "level must be AUTONOMOUS_COMMUNITY or PROVINCE." }, { status: 400 });
  }

  const periodEnd = params.get("periodEnd");
  if (periodEnd && !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
    return NextResponse.json({ error: "periodEnd must use YYYY-MM-DD." }, { status: 400 });
  }

  try {
    const values: unknown[] = [datasetId, indicatorCode, level];
    let periodFilter = "";
    if (periodEnd) {
      values.push(periodEnd);
      periodFilter = `AND (ti.period_end IS NULL OR ti.period_end <= $4::date)`;
    }
    const result = await getPool().query(`
      SELECT DISTINCT ON (a.code)
        a.code AS "areaCode",
        a.name AS "areaName",
        ti.value::float8 AS value,
        ti.unit,
        ti.period_start AS "periodStart",
        ti.period_end AS "periodEnd",
        ti.dimensions,
        d.name AS "datasetName",
        d.source_name AS "sourceName",
        d.source_url AS "sourceUrl",
        d.license_name AS "licenseName",
        d.source_sha256 AS "datasetSha256",
        ST_AsGeoJSON(a.geometry)::json AS geometry
      FROM territorial_indicators ti
      JOIN administrative_areas a ON a.code = ti.administrative_area_code
      JOIN indicator_datasets d ON d.id = ti.dataset_id
      WHERE ti.dataset_id = $1
        AND ti.indicator_code = $2
        AND a.level = $3
        ${periodFilter}
      ORDER BY a.code, ti.period_end DESC NULLS LAST, ti.imported_at DESC
    `, values);

    return NextResponse.json({
      type: "FeatureCollection",
      features: result.rows.map((row) => ({
        type: "Feature",
        id: row.areaCode,
        geometry: row.geometry,
        properties: {
          areaCode: row.areaCode,
          areaName: row.areaName,
          value: row.value,
          unit: row.unit,
          periodStart: row.periodStart,
          periodEnd: row.periodEnd,
          dimensions: row.dimensions,
          datasetName: row.datasetName,
          sourceName: row.sourceName,
          sourceUrl: row.sourceUrl,
          licenseName: row.licenseName
        }
      })),
      metadata: {
        datasetId,
        indicatorCode,
        level,
        count: result.rowCount ?? 0,
        aggregation: "latest available observation per administrative area",
        geometrySource: "administrative_areas"
      }
    });
  } catch {
    return NextResponse.json({
      error: "Territorial indicators are unavailable. Apply migration 0011 and import administrative boundaries and indicator data."
    }, { status: 503 });
  }
}
