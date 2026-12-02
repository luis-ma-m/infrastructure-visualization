import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const expected = process.env.PREVIEW_DB_MIGRATION_TOKEN;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\\s+/i, "") ?? "";
  if (!expected || supplied.length !== expected.length ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.VERCEL_ENV !== "preview") {
    return NextResponse.json({ error: "Preview environment required" }, { status: 403 });
  }
  const connectionString = process.env.INFRA_VIZ_DATABASE_URL;
  if (!connectionString) {
    return NextResponse.json({ error: "Neon Preview connection is unavailable" }, { status: 503 });
  }
  const host = new URL(connectionString).hostname;
  if (!host.endsWith(".neon.tech")) {
    return NextResponse.json({ error: "Refusing non-Neon database host" }, { status: 403 });
  }
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10000 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const files = (await readdir(path.join(process.cwd(), "database/migrations")))
      .filter((file) => /^\\d+_.*\\.sql$/.test(file)).sort();
    const applied: string[] = [];
    for (const file of files) {
      const sql = await readFile(path.join(process.cwd(), "database/migrations", file), "utf8");
      await client.query(sql);
      applied.push(file);
    }
    const result = await client.query(`
      SELECT current_database() AS database_name,
        PostGIS_Full_Version() AS postgis_version,
        to_regclass('public.raw_records') IS NOT NULL AS raw_records,
        to_regclass('public.road_events') IS NOT NULL AS road_events,
        to_regclass('public.traffic_cameras') IS NOT NULL AS traffic_cameras,
        to_regclass('public.road_event_history_event_raw_parser_uidx') IS NOT NULL AS versioned_history,
        to_regclass('public.raw_records_source_id_id_uidx') IS NOT NULL AS source_capture_key,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'road_events_source_raw_same_source_fkey') AS source_consistency_fk,
        (SELECT enabled FROM data_sources WHERE id='dgt-ettraffic') AS etraffic_enabled,
        (SELECT enabled FROM data_sources WHERE id='dgt-cameras') AS cameras_enabled
    `);
    const checks = result.rows[0];
    if (!checks.raw_records || !checks.road_events || !checks.traffic_cameras ||
        !checks.versioned_history || !checks.source_capture_key || !checks.source_consistency_fk ||
        checks.etraffic_enabled !== false || checks.cameras_enabled !== false) {
      throw new Error("Post-migration schema verification failed");
    }
    await client.query("COMMIT");
    return NextResponse.json({ status: "ok", environment: "preview", applied, checks });
  } catch (error) {
    await client.query("ROLLBACK");
    return NextResponse.json({ error: error instanceof Error ? error.message : "Migration failed" }, { status: 500 });
  } finally {
    client.release();
    await pool.end();
  }
}
