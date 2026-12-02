import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const limit = Math.min(2000, Math.max(1, Number(url.searchParams.get("limit") ?? 1000) || 1000));
    const sourceId = url.searchParams.get("sourceId");
    const values: unknown[] = [];
    let sourceFilter = "";

    if (sourceId && sourceId !== "ALL") {
      values.push(sourceId);
      sourceFilter = "AND event.source_id = $1";
    }

    values.push(limit);
    const result = await getPool().query(
      `SELECT
        event.id::text AS id,
        event.source_id AS "sourceId",
        event.external_id AS "externalId",
        event.category,
        COALESCE(event.title, event.category) AS title,
        event.description,
        event.severity,
        event.status,
        ST_Y(ST_PointOnSurface(event.geometry))::float8 AS latitude,
        ST_X(ST_PointOnSurface(event.geometry))::float8 AS longitude,
        event.country_code AS "countryCode",
        event.published_at AS "publishedAt",
        raw.fetched_at AS "observedAt",
        event.confidence::float8 AS confidence,
        source.name AS "sourceName"
      FROM road_events AS event
      INNER JOIN raw_records AS raw ON raw.id = event.raw_record_id
      INNER JOIN data_sources AS source ON source.id = event.source_id
      WHERE event.geometry IS NOT NULL
        AND NOT ST_IsEmpty(event.geometry)
        AND ST_IsValid(event.geometry)
        ${sourceFilter}
      ORDER BY raw.fetched_at DESC, event.updated_at DESC
      LIMIT $${values.length}`,
      values
    );

    const freshness = await getPool().query(
      `SELECT
        EXISTS (
          SELECT 1 FROM raw_records
          WHERE source_id = 'dgt-ettraffic'
        ) AS "hasLiveCapture",
        MAX(fetched_at) FILTER (WHERE source_id = 'dgt-ettraffic') AS "latestCaptureAt",
        MAX(fetched_at) FILTER (
          WHERE source_id = 'dgt-ettraffic' AND processing_status = 'PROCESSED'
        ) AS "latestProcessedCaptureAt"
      FROM raw_records
      WHERE source_id = 'dgt-ettraffic'`
    );

    return NextResponse.json({
      data: result.rows,
      count: result.rowCount ?? 0,
      limit,
      hasLiveCapture: Boolean(freshness.rows[0]?.hasLiveCapture),
      latestCaptureAt: freshness.rows[0]?.latestCaptureAt ?? null,
      latestProcessedCaptureAt: freshness.rows[0]?.latestProcessedCaptureAt ?? null
    }, {
      headers: { "Cache-Control": "no-store, max-age=0" }
    });
  } catch {
    return NextResponse.json(
      { error: "Road events are unavailable. Check database connectivity and ingestion status." },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}
