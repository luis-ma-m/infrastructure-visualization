import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: import("next/server").NextRequest) {\n  const country = request.nextUrl.searchParams.get("country")?.toUpperCase() ?? null;\n  if (country && !/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "country must be a two-letter ISO country code." }, { status: 400 });
  try {
    const result = await getPool().query(`SELECT
      id, name, provider, country_codes AS "countryCodes", coverage_description AS coverage,
      data_categories AS categories, format, access_kind AS "accessKind", endpoint,
      authentication_type AS "authenticationType", license_name AS license, license_url AS "licenseUrl",
      redistribution_allowed AS "redistributionAllowed", polling_interval_seconds AS "pollingIntervalSeconds",
      selected_for_new_incidents AS "selectedForNewIncidents",
      enabled, integration_status AS status, last_success_at AS "lastSuccessAt",
      last_error_at AS "lastErrorAt", last_error_message AS "lastError"
      FROM data_sources\n      WHERE ($1::text IS NULL OR $1 = ANY(country_codes) OR cardinality(country_codes) = 0)\n      ORDER BY name ASC`, [country]);
    return NextResponse.json({ data: result.rows, count: result.rowCount });
  } catch {
    return NextResponse.json({ error: "Source registry is unavailable. Check database connectivity and migrations." }, { status: 503 });
  }
}
