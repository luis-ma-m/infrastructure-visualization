import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const categories = new Set([
  "ACCIDENT", "ROADWORK", "ROAD_CLOSURE", "OBSTRUCTION", "HAZARD",
  "CONGESTION", "WEATHER", "ROAD_SURFACE", "INFRASTRUCTURE_DEFECT", "UNKNOWN"
]);
const statuses = new Set(["ACTIVE", "CLEARED", "PLANNED", "UNKNOWN"]);

function parseDate(value: string | null, name: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid ${name} date`);
  return parsed;
}

function parseBbox(value: string): [number, number, number, number] | null {
  const coordinates = value.split(",").map(Number);
  if (
    coordinates.length !== 4 || coordinates.some((coordinate) => !Number.isFinite(coordinate)) ||
    coordinates[0] < -180 || coordinates[0] > 180 ||
    coordinates[2] < -180 || coordinates[2] > 180 ||
    coordinates[1] < -90 || coordinates[1] > 90 ||
    coordinates[3] < -90 || coordinates[3] > 90 ||
    coordinates[1] >= coordinates[3] || coordinates[0] === coordinates[2]
  ) return null;
  return coordinates as [number, number, number, number];
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const values: unknown[] = [];
  const where: string[] = [];

  try {
    const bbox = params.get("bbox");
    if (bbox) {
      const coordinates = parseBbox(bbox);
      if (!coordinates) {
        return NextResponse.json({ error: "bbox must contain valid west,south,east,north WGS84 coordinates." }, { status: 400 });
      }
      if (coordinates[0] < coordinates[2]) {
        values.push(...coordinates);
        const box = `ST_MakeEnvelope($${values.length - 3}, $${values.length - 2}, $${values.length - 1}, $${values.length}, 4326)`;
        where.push(`e.geometry IS NOT NULL AND e.geometry && ${box} AND ST_Intersects(e.geometry, ${box})`);
      } else {
        values.push(coordinates[0], coordinates[1], 180, coordinates[3], -180, coordinates[1], coordinates[2], coordinates[3]);
        const westBox = `ST_MakeEnvelope($${values.length - 7}, $${values.length - 6}, $${values.length - 5}, $${values.length - 4}, 4326)`;
        const eastBox = `ST_MakeEnvelope($${values.length - 3}, $${values.length - 2}, $${values.length - 1}, $${values.length}, 4326)`;
        where.push(`e.geometry IS NOT NULL AND ((e.geometry && ${westBox} AND ST_Intersects(e.geometry, ${westBox})) OR (e.geometry && ${eastBox} AND ST_Intersects(e.geometry, ${eastBox})))`);
      }
    }

    const sourceId = params.get("sourceId");
    if (sourceId) {
      values.push(sourceId);
      where.push(`e.source_id = $${values.length}`);
    }

    const category = params.get("category")?.toUpperCase() ?? null;
    if (category) {
      if (!categories.has(category)) return NextResponse.json({ error: "Unsupported event category." }, { status: 400 });
      values.push(category);
      where.push(`e.category = $${values.length}`);
    }

    const status = params.get("status")?.toUpperCase() ?? null;
    if (status) {
      if (!statuses.has(status)) return NextResponse.json({ error: "Unsupported event status." }, { status: 400 });
      values.push(status);
      where.push(`e.status = $${values.length}`);
    }

    const country = params.get("country")?.toUpperCase() ?? null;
    if (country) {
      if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "country must be a two-letter ISO country code." }, { status: 400 });
      values.push(country);
      where.push(`e.country_code = $${values.length}`);
    }

    const from = parseDate(params.get("from"), "from");
    const to = parseDate(params.get("to"), "to");
    if (from && to && from > to) {
      return NextResponse.json({ error: "'from' must be earlier than or equal to 'to'." }, { status: 400 });
    }
    if (from) {
      values.push(from.toISOString());
      where.push(`COALESCE(e.observed_at, e.published_at, e.occurred_at) >= $${values.length}`);
    }
    if (to) {
      values.push(to.toISOString());
      where.push(`COALESCE(e.observed_at, e.published_at, e.occurred_at) <= $${values.length}`);
    }

    const limit = Number(params.get("limit") ?? 500);
    const offset = Number(params.get("offset") ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      return NextResponse.json({ error: "limit must be an integer between 1 and 1000." }, { status: 400 });
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) {
      return NextResponse.json({ error: "offset must be a non-negative integer no greater than 1000000." }, { status: 400 });
    }

    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const pool = getPool();
    const [rows, count, captureSummary] = await Promise.all([
      pool.query(`
        SELECT e.id, e.source_id AS "sourceId", s.name AS "sourceName", s.provider,
          e.external_id AS "externalId", e.category, e.subcategory, e.title, e.description,
          e.severity, e.status, e.country_code AS "countryCode", e.administrative_area AS "administrativeArea",
          e.occurred_at AS "occurredAt", e.published_at AS "publishedAt",
          e.source_updated_at AS "sourceUpdatedAt", e.observed_at AS "observedAt",
          e.expected_end_at AS "expectedEndAt", e.confidence,
          e.parser_version AS "parserVersion", raw.parser_version AS "captureParserVersion",
          COALESCE(rs.road_name, e.provenance->>'roadName') AS "roadName",
          e.raw_record_id AS "rawRecordId", raw.content_hash AS "contentHash",
          raw.content_type AS "contentType", raw.processing_status AS "processingStatus",
          raw.fetched_at AS "fetchedAt", e.created_at AS "ingestedAt",
          e.provenance,
          CASE WHEN e.geometry IS NOT NULL AND NOT ST_IsEmpty(e.geometry)
            THEN ST_X(ST_PointOnSurface(e.geometry)) ELSE NULL END AS longitude,
          CASE WHEN e.geometry IS NOT NULL AND NOT ST_IsEmpty(e.geometry)
            THEN ST_Y(ST_PointOnSurface(e.geometry)) ELSE NULL END AS latitude,
          CASE WHEN e.geometry IS NOT NULL AND NOT ST_IsEmpty(e.geometry)
            THEN ST_AsGeoJSON(e.geometry)::json ELSE NULL END AS geometry
        FROM road_events e
        JOIN data_sources s ON s.id = e.source_id
        JOIN raw_records raw ON raw.id = e.raw_record_id
        LEFT JOIN road_segments rs ON rs.id = e.road_segment_id
        ${clause}
        ORDER BY COALESCE(e.source_updated_at, e.observed_at, e.published_at, e.occurred_at, e.created_at) DESC, e.id
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}
      `, [...values, limit, offset]),
      pool.query(`SELECT COUNT(*)::int AS total FROM road_events e ${clause}`, values),
      pool.query(`
        SELECT
          MAX(fetched_at) AS "latestCaptureAt",
          MAX(fetched_at) FILTER (WHERE processing_status = 'PROCESSED') AS "latestProcessedCaptureAt",
          COUNT(*) FILTER (WHERE processing_status = 'PENDING')::int AS "pendingCaptures",
          COUNT(*) FILTER (WHERE processing_status = 'FAILED')::int AS "failedCaptures",
          COUNT(*) FILTER (WHERE processing_status = 'PROCESSED')::int AS "processedCaptures"
        FROM raw_records
        WHERE ($1::text IS NULL OR source_id = $1)
      `, [sourceId])
    ]);

    const total = count.rows[0]?.total ?? 0;
    const capture = captureSummary.rows[0] ?? {};
    const hasQueryableRecords = total > 0;
    return NextResponse.json({
      data: rows.rows,
      pagination: { limit, offset, total, hasMore: offset + rows.rows.length < total },
      filters: {
        bbox: bbox ?? null, sourceId, category, status, country,
        from: from?.toISOString() ?? null, to: to?.toISOString() ?? null
      },
      dataStatus: {
        hasQueryableRecords,
        latestCaptureAt: capture.latestCaptureAt ?? null,
        latestProcessedCaptureAt: capture.latestProcessedCaptureAt ?? null,
        pendingCaptures: capture.pendingCaptures ?? 0,
        failedCaptures: capture.failedCaptures ?? 0,
        processedCaptures: capture.processedCaptures ?? 0
      }
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Invalid ")) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: "Road events are unavailable. Check database connectivity and migrations." },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}
