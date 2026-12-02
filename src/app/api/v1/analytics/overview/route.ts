import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const country = request.nextUrl.searchParams.get("country")?.toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "country must be a two-letter ISO country code." }, { status: 400 });
  const values: unknown[] = [];
  const filter = country ? (values.push(country), "WHERE country_code = $1") : "";

  try {
    const pool = getPool();
    const [events, categories, sources, segments, freshness] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
        COUNT(*) FILTER (WHERE status = 'CLEARED')::int AS cleared
        FROM road_events ${filter}`, values),
      pool.query(`SELECT category, COUNT(*)::int AS count FROM road_events ${filter} GROUP BY category ORDER BY count DESC`, values),
      pool.query(`SELECT s.id, s.name, COUNT(e.id)::int AS count
        FROM data_sources s LEFT JOIN road_events e ON e.source_id = s.id
        ${country ? "AND e.country_code = $1" : ""}
        GROUP BY s.id, s.name ORDER BY count DESC, s.name`, values),
      pool.query(`SELECT COUNT(*)::int AS total FROM road_segments ${filter}`, values),
      pool.query(`SELECT MAX(r.fetched_at) AS latest_capture_at,
        MAX(r.fetched_at) FILTER (WHERE r.processing_status = 'PROCESSED') AS latest_processed_capture_at
        FROM raw_records r JOIN data_sources s ON s.id = r.source_id
        ${country ? "WHERE cardinality(s.country_codes) = 0 OR $1 = ANY(s.country_codes)" : ""}`, values)
    ]);
    return NextResponse.json({
      scope: { country: country ?? null },
      events: events.rows[0], eventsByCategory: categories.rows, eventsBySource: sources.rows,
      roadSegments: segments.rows[0]?.total ?? 0,
      latestCaptureAt: freshness.rows[0]?.latest_capture_at ?? null,
      latestProcessedCaptureAt: freshness.rows[0]?.latest_processed_capture_at ?? null,
      coverage: { status: "NOT_COMPUTED", explanation: "Source coverage is not yet measured. Zero events must not be interpreted as zero road problems." }
    });
  } catch {
    return NextResponse.json({ error: "Analytics are unavailable. Check database connectivity and migrations." }, { status: 503 });
  }
}
