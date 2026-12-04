import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const datasetId = params.get("datasetId");
  const indicatorCode = params.get("indicatorCode");
  const areaCode = params.get("areaCode");
  if (!datasetId || !/^[a-z0-9][a-z0-9-]{1,79}$/.test(datasetId)) {
    return NextResponse.json({ error: "A valid datasetId is required." }, { status: 400 });
  }
  if (indicatorCode && !/^[a-zA-Z0-9_.-]{1,100}$/.test(indicatorCode)) {
    return NextResponse.json({ error: "Invalid indicatorCode." }, { status: 400 });
  }
  try {
    const values: unknown[] = [datasetId];
    let filters = "";
    if (indicatorCode) { values.push(indicatorCode); filters += " AND indicator_code=$" + values.length; }
    if (areaCode) { values.push(areaCode); filters += " AND area_code=$" + values.length; }
    const result = await getPool().query(`
      SELECT indicator_code AS "indicatorCode", geographic_level AS "geographicLevel",
        area_code AS "areaCode", area_name AS "areaName", period_year AS year,
        value::float8 AS value, unit, dimensions, source_row_reference AS "sourceRowReference"
      FROM static_indicator_observations
      WHERE dataset_id=$1 ${filters}
      ORDER BY period_year, area_name
    `, values);
    return NextResponse.json({ data: result.rows, count: result.rowCount ?? 0 });
  } catch {
    return NextResponse.json({ error: "Indicator series unavailable. Import the static datasets first." }, { status: 503 });
  }
}
