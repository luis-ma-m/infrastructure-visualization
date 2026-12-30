import { NextRequest } from "next/server";
import { GET as getRoadSectionConditions } from "../../road-section-conditions/route";
import { handleCountryApi } from "@/lib/server/country-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ country: string }> },
) {
  const { country } = await context.params;
  return handleCountryApi(request, country, getRoadSectionConditions);
}
