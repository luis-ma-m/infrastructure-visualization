import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest, NextResponse } from "next/server";
import { handleCountryApi } from "../src/lib/server/country-api.ts";
import { readFile } from "node:fs/promises";

test("country-scoped API injects normalized country into the handler and response", async () => {
  const request = new NextRequest("http://localhost/api/v1/fr/sources");
  let handlerCountry = null;
  const response = await handleCountryApi(request, "fr", async (scopedRequest) => {
    handlerCountry = scopedRequest.nextUrl.searchParams.get("country");
    return NextResponse.json({ data: [], count: 0 });
  });
  assert.equal(handlerCountry, "FR");
  assert.deepEqual(await response.json(), { data: [], count: 0, country: "FR", countryCode: "FR" });
  assert.equal(response.status, 200);
});

test("country-scoped API rejects a query country that conflicts with the path", async () => {
  const request = new NextRequest("http://localhost/api/v1/fr/sources?country=ES");
  let handlerCalled = false;
  const response = await handleCountryApi(request, "fr", async () => {
    handlerCalled = true;
    return NextResponse.json({});
  });
  assert.equal(response.status, 400);
  assert.equal(handlerCalled, false);
  assert.deepEqual(await response.json(), {
    error: "Country in query string must match the country path segment.",
    pathCountry: "FR",
    queryCountry: "ES"
  });
});

test("country-scoped API rejects invalid path country codes", async () => {
  const request = new NextRequest("http://localhost/api/v1/fra/sources");
  const response = await handleCountryApi(request, "fra", async () => NextResponse.json({}));
  assert.equal(response.status, 400);
});

test("country-scoped API preserves handler error status and payload", async () => {
  const request = new NextRequest("http://localhost/api/v1/fr/sources");
  const response = await handleCountryApi(request, "FR", async () =>
    NextResponse.json({ error: "Database unavailable" }, { status: 503 })
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "Database unavailable",
    country: "FR",
    countryCode: "FR"
  });
});

test("legacy unscoped routes remain present alongside country-scoped wrappers", async () => {
  const legacyPaths = [
    "../src/app/api/v1/sources/route.ts",
    "../src/app/api/v1/administrative-areas/route.ts",
    "../src/app/api/v1/road-section-conditions/route.ts",
    "../src/app/api/v1/historical-crashes/route.ts"
  ];
  const countryPaths = [
    "../src/app/api/v1/[country]/sources/route.ts",
    "../src/app/api/v1/[country]/administrative-areas/route.ts",
    "../src/app/api/v1/[country]/road-section-conditions/route.ts",
    "../src/app/api/v1/[country]/historical-crashes/route.ts"
  ];
  const [legacy, scoped] = await Promise.all([
    Promise.all(legacyPaths.map((path) => readFile(new URL(path, import.meta.url), "utf8"))),
    Promise.all(countryPaths.map((path) => readFile(new URL(path, import.meta.url), "utf8")))
  ]);
  assert.equal(legacy.length, 4);
  for (const route of scoped) {
    assert.match(route, /handleCountryApi/);
    assert.match(route, /context: \{ params: Promise<\{ country: string \}> \}/);
  }
});
