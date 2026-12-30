import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ country: string }> }) {
  const { country: rawCountry } = await context.params;
  const country = rawCountry.toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "Country must be a two-letter ISO code." }, { status: 400 });
  const params = request.nextUrl.searchParams;
  const bbox = params.get("bbox");
  if (!bbox) return NextResponse.json({ error: "bbox is required to keep road-reference marker queries bounded." }, { status: 400 });
  const coordinates = bbox.split(",").map(Number);
  if (coordinates.length !== 4 || coordinates.some((value) => !Number.isFinite(value)) ||
      coordinates[0] < -180 || coordinates[0] > 180 || coordinates[2] < -180 || coordinates[2] > 180 ||
      coordinates[1] < -90 || coordinates[1] > 90 || coordinates[3] < -90 || coordinates[3] > 90 ||
      coordinates[1] >= coordinates[3] || coordinates[0] === coordinates[2]) {
    return NextResponse.json({ error: "bbox must contain valid west,south,east,north WGS84 coordinates." }, { status: 400 });
  }
  const limit = Number(params.get("limit") ?? 2000);
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) return NextResponse.json({ error: "limit must be an integer between 1 and 5000." }, { status: 400 });
  const values: unknown[] = [...coordinates];
  const where = ["country_code = $5", "geometry && ST_MakeEnvelope($1,$2,$3,$4,4326)", "ST_Intersects(geometry,ST_MakeEnvelope($1,$2,$3,$4,4326))"];
  values.push(country);
  const roadReference = params.get("roadReference");
  if (roadReference) { values.push(roadReference.trim()); where.push("road_reference = $" + values.length); }
  const department = params.get("department");
  if (department) { values.push(department.trim().toUpperCase()); where.push("department_code = $" + values.length); }
  values.push(limit);
  try {
    const result = await getPool().query(`
      SELECT id, external_id AS "externalId", road_reference AS "roadReference",
        department_code AS "departmentCode", concessioned, pr,
        abscissa_meters AS "abscissaMeters", abs_pr_flag AS "absPrFlag",
        cumulative_abscissa_meters AS "cumulativeAbscissaMeters", source_attributes AS "sourceAttributes",
        side, x_lambert93 AS "xLambert93", y_lambert93 AS "yLambert93",
        z_lambert93 AS "zLambert93", source_vintage AS "sourceVintage",
        source_hash AS "sourceHash", ST_AsGeoJSON(geometry)::json AS geometry
      FROM road_reference_markers
      WHERE ${where.join(" AND ")}
      ORDER BY road_reference, department_code, pr, abscissa_meters
      LIMIT $${values.length}
    `, values);
    return NextResponse.json({
      type: "FeatureCollection",
      country,
      countryCode: country,
      features: result.rows.map((row) => ({
        type: "Feature", id: row.id, geometry: row.geometry,
        properties: {
          externalId: row.externalId, roadReference: row.roadReference,
          departmentCode: row.departmentCode, concessioned: row.concessioned,
          pr: row.pr, abscissaMeters: row.abscissaMeters, absPrFlag: row.absPrFlag,
          cumulativeAbscissaMeters: row.cumulativeAbscissaMeters, sourceAttributes: row.sourceAttributes,
          side: row.side, xLambert93: row.xLambert93, yLambert93: row.yLambert93,
          zLambert93: row.zLambert93, sourceVintage: row.sourceVintage,
          sourceHash: row.sourceHash, sourceCrs: "EPSG:2154", geometryCrs: "EPSG:4326"
        }
      })),
      count: result.rowCount,
      truncated: result.rowCount === limit
    });
  } catch {
    return NextResponse.json({ error: "Road-reference markers are unavailable. Check migration 0017 and database connectivity." }, { status: 503 });
  }
}
