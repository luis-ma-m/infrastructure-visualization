import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getPool } from "../../../../../lib/server/db.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const sourceId = params.get("sourceId");
  const status = (params.get("status") ?? "ACTIVE").toUpperCase();
  const limit = Number(params.get("limit") ?? 50);
  const offset = Number(params.get("offset") ?? 0);
  if (!["ACTIVE", "RESOLVED", "ALL"].includes(status)) {
    return NextResponse.json({ error: "status must be ACTIVE, RESOLVED or ALL." }, { status: 400 });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return NextResponse.json({ error: "limit must be an integer between 1 and 100." }, { status: 400 });
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
    return NextResponse.json({ error: "offset must be an integer between 0 and 10000." }, { status: 400 });
  }

  const values: unknown[] = [];
  const filters: string[] = [];
  if (sourceId) {
    values.push(sourceId);
    filters.push(`alert.source_id = $${values.length}`);
  }
  if (status !== "ALL") {
    values.push(status);
    filters.push(`alert.status = $${values.length}`);
  }
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

  try {
    const pool = getPool();
    const [rows, count] = await Promise.all([
      pool.query(`
        SELECT alert.id, alert.source_id AS "sourceId", source.name AS "sourceName",
          alert.alert_type AS "alertType", alert.fingerprint, alert.status,
          alert.first_seen_at AS "firstSeenAt", alert.last_seen_at AS "lastSeenAt",
          alert.last_notified_at AS "lastNotifiedAt", alert.occurrences, alert.details
        FROM source_alert_states alert
        JOIN data_sources source ON source.id = alert.source_id
        ${where}
        ORDER BY CASE WHEN alert.status = 'ACTIVE' THEN 0 ELSE 1 END,
          alert.last_seen_at DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}
      `, [...values, limit, offset]),
      pool.query(`
        SELECT COUNT(*)::int AS total
        FROM source_alert_states alert
        ${where}
      `, values)
    ]);
    const total = Number(count.rows[0]?.total ?? 0);
    return NextResponse.json({
      data: rows.rows,
      pagination: { limit, offset, total, hasMore: offset + rows.rows.length < total },
      notificationsConfigured: false
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch {
    return NextResponse.json({ error: "Source alerts are unavailable. Check database connectivity and migrations." }, { status: 503 });
  }
}
