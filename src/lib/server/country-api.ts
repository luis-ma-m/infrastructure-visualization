import { NextRequest, NextResponse } from "next/server";

type ApiHandler = (request: NextRequest) => Promise<NextResponse>;

/**
 * Executes a country-scoped API handler using the ISO 3166-1 alpha-2 code
 * encoded in the URL path (for example /api/v1/fr/administrative-areas).
 * A query-string country is accepted only when it agrees with the path.
 */
export async function handleCountryApi(
  request: NextRequest,
  rawCountry: string,
  handler: ApiHandler,
): Promise<NextResponse> {
  const country = rawCountry.toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    return NextResponse.json(
      { error: "Country path segment must be a two-letter ISO 3166-1 alpha-2 code." },
      { status: 400 },
    );
  }

  const url = new URL(request.url);
  const queryCountry = url.searchParams.get("country")?.toUpperCase();
  if (queryCountry && queryCountry !== country) {
    return NextResponse.json(
      { error: "Country in query string must match the country path segment.", pathCountry: country, queryCountry },
      { status: 400 },
    );
  }
  url.searchParams.set("country", country);

  const scopedRequest = new NextRequest(url, { method: request.method, headers: request.headers });
  const response = await handler(scopedRequest);
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return response;

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json; charset=utf-8");
  return NextResponse.json(
    { ...body, country, countryCode: country },
    { status: response.status, headers },
  );
}
