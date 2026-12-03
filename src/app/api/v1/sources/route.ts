import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const result = await getPool().query(`SELECT
      id, name, provider, country_codes AS "countryCodes", coverage_description AS coverage,
      data_categories AS categories, format, access_kind AS "accessKind", endpoint,
      authentication_type AS "authenticationType", license_name AS license, license_url AS "licenseUrl",
      redistribution_allowed AS "redistributionAllowed", polling_interval_seconds AS "pollingIntervalSeconds",
      selected_for_new_incidents AS "selectedForNewIncidents",\n      enabled, integration_status AS status, last_success_at AS "lastSuccessAt",
      last_error_at AS "lastErrorAt", last_error_message AS "lastError"
      FROM data_sources ORDER BY name ASC`);
    return NextResponse.json({ data: result.rows, count: result.rowCount });
  } catch {
    return NextResponse.json({ error: "Source registry is unavailable. Check database connectivity and migrations." }, { status: 503 });
  }
}
