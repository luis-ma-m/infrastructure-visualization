import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const bbox = url.searchParams.get("bbox");
    const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get("limit") ?? 2000) || 2000));
    const values: unknown[] = [];
    let where = "";
    if (bbox) {
      const parts = bbox.split(",").map(Number);
      if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value)) ||
          parts[0] < -180 || parts[2] > 180 || parts[1] < -90 || parts[3] > 90 ||
          parts[0] >= parts[2] || parts[1] >= parts[3]) {
        return NextResponse.json({ error: "Invalid bbox. Expected west,south,east,north in WGS84." }, { status: 400 });
      }
      values.push(parts[0], parts[1], parts[2], parts[3]);
      where = "WHERE ST_Intersects(geometry, ST_MakeEnvelope($1,$2,$3,$4,4326))";
    }
    values.push(limit + 1);
    const result = await getPool().query(
      `SELECT external_id AS "externalId", road_name AS "roadName",
        kilometer_point::float8 AS "kilometerPoint", direction, latitude, longitude,
        province_code AS "provinceCode", source_date AS "sourceDate",
        '/api/v1/cameras/' || external_id || '/image' AS "imageUrl",
        ST_AsGeoJSON(geometry)::json AS geometry
       FROM traffic_cameras ${where}
       ORDER BY road_name NULLS LAST, kilometer_point NULLS LAST, external_id
       LIMIT $${values.length}`,
      values
    );
    return NextResponse.json({ data: result.rows.slice(0, limit), count: Math.min(result.rowCount ?? 0, limit), limit, truncated: (result.rowCount ?? 0) > limit });
  } catch {
    return NextResponse.json({ error: "Camera catalogue is unavailable. Check DGT camera ingestion and database connectivity." }, { status: 503 });
  }
}
