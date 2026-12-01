import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const result = await getPool().query<{ now: string; postgis_version: string | null }>(
      "SELECT now()::text AS now, PostGIS_Full_Version() AS postgis_version"
    );
    return NextResponse.json({ status: "ok", database: "connected", postgis: result.rows[0]?.postgis_version ?? "unavailable", checkedAt: result.rows[0]?.now });
  } catch {
    return NextResponse.json({ status: "unavailable", database: "disconnected" }, { status: 503 });
  }
}
