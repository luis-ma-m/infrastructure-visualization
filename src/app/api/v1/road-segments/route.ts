import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const bbox = params.get("bbox");
  if (!bbox) return NextResponse.json({ error: "bbox is required to keep road-network queries bounded." }, { status: 400 });

  const coordinates = bbox.split(",").map(Number);
  if (
    coordinates.length !== 4 || coordinates.some((value) => !Number.isFinite(value)) ||
    coordinates[0] < -180 || coordinates[0] > 180 || coordinates[2] < -180 || coordinates[2] > 180 ||
    coordinates[1] < -90 || coordinates[1] > 90 || coordinates[3] < -90 || coordinates[3] > 90 ||
    coordinates[1] >= coordinates[3] || coordinates[0] === coordinates[2]
  ) return NextResponse.json({ error: "bbox must contain valid west,south,east,north WGS84 coordinates." }, { status: 400 });

  const limit = Number(params.get("limit") ?? 3000);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10000) return NextResponse.json({ error: "limit must be an integer between 1 and 10000." }, { status: 400 });

  const values: unknown[] = [...coordinates];
  const where: string[] = [];
  if (coordinates[0] <= coordinates[2]) {
    where.push("geometry && ST_MakeEnvelope($1, $2, $3, $4, 4326)", "ST_Intersects(geometry, ST_MakeEnvelope($1, $2, $3, $4, 4326))");
  } else {
    values.splice(0, 4, coordinates[0], coordinates[1], 180, coordinates[3], -180, coordinates[1], coordinates[2], coordinates[3]);
    where.push("((geometry && ST_MakeEnvelope($1, $2, $3, $4, 4326) AND ST_Intersects(geometry, ST_MakeEnvelope($1, $2, $3, $4, 4326))) OR (geometry && ST_MakeEnvelope($5, $6, $7, $8, 4326) AND ST_Intersects(geometry, ST_MakeEnvelope($5, $6, $7, $8, 4326))))");
  }
  const country = params.get("country")?.toUpperCase();
  if (country) {
    if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "country must be a two-letter ISO country code." }, { status: 400 });
    values.push(country);
    where.push(`country_code = $${values.length}`);
  }
  const roadClass = params.get("roadClass");
  if (roadClass) {
    values.push(roadClass);
    where.push(`road_class = $${values.length}`);
  }
  values.push(limit);

  try {
    const result = await getPool().query(`
      SELECT road_segments.id, road_segments.source_id AS "sourceId", road_segments.external_id AS "externalId", road_segments.country_code AS "countryCode",
        road_segments.road_name AS "roadName", road_segments.road_reference AS "roadReference", road_segments.road_class AS "roadClass",
        road_segments.surface_type AS "surfaceType", road_segments.length_meters AS "lengthMeters", road_segments.properties, ST_AsGeoJSON(road_segments.geometry)::json AS geometry,
        data_sources.name AS "sourceName", data_sources.provider AS "sourceProvider", data_sources.license_name AS "sourceLicense", data_sources.license_url AS "sourceLicenseUrl", data_sources.endpoint AS "sourceEndpoint"
      FROM road_segments JOIN data_sources ON data_sources.id = road_segments.source_id WHERE ${where.join(" AND ")}
      ORDER BY road_class NULLS LAST, road_name NULLS LAST LIMIT $${values.length}
    `, values);
    return NextResponse.json({
      type: "FeatureCollection",
      features: result.rows.map((row) => ({
        type: "Feature", id: row.id, geometry: row.geometry,
        properties: {
          sourceId: row.sourceId, externalId: row.externalId, countryCode: row.countryCode,
          roadName: row.roadName, roadReference: row.roadReference, roadClass: row.roadClass,
          surfaceType: row.surfaceType, lengthMeters: row.lengthMeters,
          sourceName: row.sourceName, sourceProvider: row.sourceProvider, sourceLicense: row.sourceLicense,
          sourceLicenseUrl: row.sourceLicenseUrl, sourceEndpoint: row.sourceEndpoint, provenance: row.properties
        }
      })),
      count: result.rowCount,
      truncated: result.rowCount === limit
    });
  } catch {
    return NextResponse.json({ error: "Road segments are unavailable. Check database connectivity and migrations." }, { status: 503 });
  }
}
