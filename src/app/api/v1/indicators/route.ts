import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const result = await getPool().query(`
      SELECT d.id, d.name, d.description, d.source_name AS "sourceName",
        d.source_url AS "sourceUrl", d.license_name AS "licenseName",
        d.license_url AS "licenseUrl", d.geographic_level AS "geographicLevel",
        d.status, count(o.id)::int AS "observationCount",
        min(o.period_year)::int AS "periodStart", max(o.period_year)::int AS "periodEnd",
        min(o.unit) AS unit,
        array_agg(DISTINCT o.indicator_code) FILTER (WHERE o.indicator_code IS NOT NULL) AS indicators
      FROM indicator_datasets d
      LEFT JOIN static_indicator_observations o ON o.dataset_id=d.id
      GROUP BY d.id
      ORDER BY d.name
    `);
    return NextResponse.json({ data: result.rows });
  } catch {
    return NextResponse.json({ error: "Static indicator catalogue unavailable. Apply migrations 0011–0012 and import the Spanish datasets." }, { status: 503 });
  }
}
