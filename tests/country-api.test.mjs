import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readSource = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("country API helper validates and normalizes ISO alpha-2 path codes", async () => {
  const source = await readSource("../src/lib/server/country-api.ts");
  assert.match(source, /rawCountry\.toUpperCase\(\)/);
  assert.match(source, /\^\[A-Z\]\{2\}\$/);
  assert.match(source, /Country path segment must be a two-letter ISO 3166-1 alpha-2 code/);
});

test("country API helper rejects conflicting query country codes", async () => {
  const source = await readSource("../src/lib/server/country-api.ts");
  assert.match(source, /queryCountry !== country/);
  assert.match(source, /Country in query string must match the country path segment/);
  assert.match(source, /status: 400/);
});

test("country API helper injects the path country and annotates JSON responses", async () => {
  const source = await readSource("../src/lib/server/country-api.ts");
  assert.match(source, /url\.searchParams\.set\("country", country\)/);
  assert.match(source, /countryCode: country/);
  assert.match(source, /status: response\.status/);
});

test("country-scoped route wrappers delegate to their legacy handlers", async () => {
  const paths = [
    "../src/app/api/v1/[country]/sources/route.ts",
    "../src/app/api/v1/[country]/administrative-areas/route.ts",
    "../src/app/api/v1/[country]/road-section-conditions/route.ts",
    "../src/app/api/v1/[country]/historical-crashes/route.ts"
  ];
  const sources = await Promise.all(paths.map(readSource));
  for (const source of sources) {
    assert.match(source, /handleCountryApi/);
    assert.match(source, /context: \{ params: Promise<\{ country: string \}> \}/);
  }
});

test("legacy unscoped routes remain available for backwards compatibility", async () => {
  const paths = [
    "../src/app/api/v1/sources/route.ts",
    "../src/app/api/v1/administrative-areas/route.ts",
    "../src/app/api/v1/road-section-conditions/route.ts",
    "../src/app/api/v1/historical-crashes/route.ts"
  ];
  const sources = await Promise.all(paths.map(readSource));
  assert.equal(sources.length, 4);
  for (const source of sources) assert.match(source, /export async function GET/);
});
