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
      where = "WHERE c.geometry && ST_MakeEnvelope($1,$2,$3,$4,4326) AND ST_Intersects(c.geometry, ST_MakeEnvelope($1,$2,$3,$4,4326))";
    }
    values.push(limit + 1);
    const pool = getPool();
    const [result, catalogue] = await Promise.all([
      pool.query(
        `SELECT c.external_id AS "externalId", c.road_name AS "roadName",
          c.kilometer_point::float8 AS "kilometerPoint", c.direction, c.latitude, c.longitude,
          c.province_code AS "provinceCode", c.source_date AS "sourceDate",
          '/api/v1/cameras/' || c.external_id || '/image' AS "imageUrl",
          ST_AsGeoJSON(c.geometry)::json AS geometry,
          c.catalog_presence_status AS "catalogPresenceStatus",
          c.last_seen_in_catalog_at AS "lastSeenInCatalogAt",
          c.last_catalog_processed_at AS "lastCatalogProcessedAt",
          c.image_status AS "imageStatus", c.image_checked_at AS "imageCheckedAt",
          c.image_fetched_at AS "imageFetchedAt", c.image_last_modified AS "imageLastModified",
          c.image_content_length AS "imageContentLength", c.image_error AS "imageError",
          CASE WHEN c.image_fetched_at IS NOT NULL
            THEN GREATEST(0, EXTRACT(EPOCH FROM (now() - c.image_fetched_at)))::int
            ELSE NULL END AS "imageAgeSeconds"
         FROM traffic_cameras c ${where}
         ORDER BY c.road_name NULLS LAST, c.kilometer_point NULLS LAST, c.external_id
         LIMIT $${values.length}`,
        values
      ),
      pool.query(`
        SELECT
          MAX(fetched_at) AS "latestCaptureAt",
          MAX(fetched_at) FILTER (WHERE processing_status = 'PROCESSED') AS "latestProcessedCaptureAt",
          COUNT(*) FILTER (WHERE processing_status = 'PENDING')::int AS "pendingCaptures",
          COUNT(*) FILTER (WHERE processing_status = 'FAILED')::int AS "failedCaptures"
        FROM raw_records WHERE source_id = 'dgt-cameras'
      `)
    ]);
    const cameras = result.rows.slice(0, limit);
    return NextResponse.json({
      data: cameras,
      count: cameras.length,
      limit,
      truncated: (result.rowCount ?? 0) > limit,
      catalogue: catalogue.rows[0]
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    const dbError = error && typeof error === "object" ? error : {};
    console.error("GET /api/v1/cameras failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      message: error instanceof Error ? error.message : "Unknown database error",
      code: "code" in dbError ? dbError.code : undefined,
      constraint: "constraint" in dbError ? dbError.constraint : undefined,
      table: "table" in dbError ? dbError.table : undefined,
      column: "column" in dbError ? dbError.column : undefined
    });
    return NextResponse.json({ error: "Camera catalogue is unavailable. Check DGT camera ingestion and database connectivity." }, { status: 503 });
  }
}
