import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  parseEventBbox,
  parseEventDate,
  parseEventPagination
} from "../src/lib/server/events-api-contract.ts";

test("bbox accepts normal WGS84 extents", () => {
  assert.deepEqual(parseEventBbox("-9.5,35.8,4.4,43.9"), {
    west: -9.5, south: 35.8, east: 4.4, north: 43.9, crossesAntimeridian: false
  });
});

test("bbox supports antimeridian-crossing extents", () => {
  const bbox = parseEventBbox("170,-20,-175,20");
  assert.equal(bbox?.crossesAntimeridian, true);
});

test("bbox rejects invalid WGS84 bounds and zero-area extents", () => {
  assert.equal(parseEventBbox("-181,0,10,20"), null);
  assert.equal(parseEventBbox("-10,-91,10,20"), null);
  assert.equal(parseEventBbox("-10,20,10,20"), null);
  assert.equal(parseEventBbox("-10,0,-10,20"), null);
});

test("missing provider date remains null; invalid date is rejected", () => {
  assert.equal(parseEventDate(null, "from"), null);
  assert.equal(parseEventDate("", "to"), null);
  assert.equal(parseEventDate("2026-12-02T10:00:00Z", "from")?.toISOString(), "2026-12-02T10:00:00.000Z");
  assert.throws(() => parseEventDate("not-a-date", "from"), /Invalid from date/);
});

test("pagination defaults and enforces documented bounds", () => {
  assert.deepEqual(parseEventPagination(null, null), { limit: 500, offset: 0 });
  assert.deepEqual(parseEventPagination("1000", "1000000"), { limit: 1000, offset: 1000000 });
  assert.equal("error" in parseEventPagination("1001", "0"), true);
  assert.equal("error" in parseEventPagination("10", "-1"), true);
  assert.equal("error" in parseEventPagination("1.5", "0"), true);
});

test("events API keeps capture, observation and ingestion timestamps distinct", async () => {
  const route = await readFile(new URL("../src/app/api/v1/events/route.ts", import.meta.url), "utf8");
  assert.match(route, /e\.observed_at AS "observedAt"/);
  assert.match(route, /raw\.fetched_at AS "fetchedAt"/);
  assert.match(route, /e\.created_at AS "ingestedAt"/);
  assert.doesNotMatch(route, /raw\.fetched_at AS "observedAt"/);
  assert.match(route, /ST_AsGeoJSON\(e\.geometry\)::json AS geometry/);
  assert.match(route, /ST_PointOnSurface\(e\.geometry\)/);
});

test("empty API results never trigger an implicit demo fallback", async () => {
  const app = await readFile(new URL("../src/components/road-intelligence-app.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(app, /import\s*\{[^}]*demoEvents/);
  assert.match(app, /setDataMode\(nextEvents\.length \? "database" : "empty"\)/);
  assert.match(app, /setDataMode\("unavailable"\)/);
});
