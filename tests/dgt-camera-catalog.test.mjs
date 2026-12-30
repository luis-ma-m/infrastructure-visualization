import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DgtCameraCatalogParserV1 } from "../src/lib/server/parsers/dgt-cameras-v1.ts";

const parser = new DgtCameraCatalogParserV1();

async function parseFixture(name) {
  const payload = await readFile(new URL(`./fixtures/${name}`, import.meta.url));
  return parser.parse({
    rawRecordId: "00000000-0000-4000-8000-000000000001",
    sourceId: "dgt-cameras",
    payload,
    contentType: "application/json",
    fetchedAt: new Date("2026-12-02T10:20:00Z"),
    sourceUpdatedAt: null
  });
}

test("camera parser accepts catalogue records and preserves source fields", async () => {
  const result = await parseFixture("dgt-camera-catalog-synthetic.json");
  assert.equal(result.sourceItemCount, 2);
  assert.equal(result.records.length, 2);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.records[0].latitude, 42.0676);
  assert.equal(result.records[0].longitude, -4.2227);
  assert.equal(result.records[0].imageExternalId, "301");
  assert.equal(result.records[0].sourceDate, "2026-12-02T10:15:00");
  assert.equal(result.records[1].imageExternalId, "63");
});

test("camera parser rejects empty catalogues rather than marking all cameras absent", async () => {
  await assert.rejects(
    () => parseFixture("dgt-camera-catalog-empty.json"),
    /zero cameras/
  );
});

test("camera parser rejects unapproved image hosts and invalid coordinates", async () => {
  const payload = Buffer.from(JSON.stringify({
    camaras: [
      { id: "64", latitud: "91", longitud: "0", imagen: "https://etraffic.dgt.es/camarasEtraffic/64.jpg" },
      { id: "65", latitud: "40", longitud: "-3", imagen: "https://evil.example/65.jpg" }
    ]
  }));
  const result = await parser.parse({
    rawRecordId: "00000000-0000-4000-8000-000000000002",
    sourceId: "dgt-cameras",
    payload,
    contentType: "application/json",
    fetchedAt: new Date(),
    sourceUpdatedAt: null
  });
  assert.equal(result.records.length, 0);
  assert.equal(result.rejected.length, 2);
});

test("camera parser rejects duplicate external identifiers", async () => {
  const payload = Buffer.from(JSON.stringify({
    camaras: [
      { id: "66", latitud: "40", longitud: "-3" },
      { id: "66", latitud: "41", longitud: "-4" }
    ]
  }));
  const result = await parser.parse({
    rawRecordId: "00000000-0000-4000-8000-000000000003",
    sourceId: "dgt-cameras",
    payload,
    contentType: "application/json",
    fetchedAt: new Date(),
    sourceUpdatedAt: null
  });
  assert.equal(result.records.length, 1);
  assert.equal(result.rejected[0]?.code, "DUPLICATE_CAMERA_ID");
});


test("DATEX II DevicePublication parser extracts camera location and DGT image", async () => {
  const xml = '<d:DevicePublication xmlns:d="urn:datex"><d:device id="62"><d:typeOfDevice>camera</d:typeOfDevice><d:pointCoordinates><d:latitude>42.304092</d:latitude><d:longitude>-0.4282263</d:longitude></d:pointCoordinates><d:roadName>A-23</d:roadName><d:kilometerPoint>379.9</d:kilometerPoint><d:province>HUESCA</d:province><d:deviceUrl>https://etraffic.dgt.es/camarasEtraffic/168408.jpg</d:deviceUrl></d:device><d:device id="70"><d:typeOfDevice>trafficSignal</d:typeOfDevice></d:device></d:DevicePublication>';
  const result = await parser.parse({rawRecordId:"datex",sourceId:"dgt-cameras",payload:Buffer.from(xml),contentType:"application/xml",fetchedAt:new Date(),sourceUpdatedAt:null});
  assert.equal(result.sourceItemCount,1);
  assert.equal(result.records.length,1);
  assert.equal(result.records[0].externalId,"62");
  assert.equal(result.records[0].latitude,42.304092);
  assert.equal(result.records[0].longitude,-0.4282263);
  assert.equal(result.records[0].imageExternalId,"168408");
});
test("DATEX II parser rejects DTD and external entity declarations", async () => {
  await assert.rejects(() => parser.parse({rawRecordId:"xxe",sourceId:"dgt-cameras",payload:Buffer.from('<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]><x/>'),contentType:"application/xml",fetchedAt:new Date(),sourceUpdatedAt:null}), /DTD or entity/);
});
