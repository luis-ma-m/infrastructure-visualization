import test from "node:test";
import assert from "node:assert/strict";
import { DgtEtrafficParserV1 } from "../src/lib/server/parsers/dgt-ettraffic-v1.ts";
import { DgtEtrafficConnector, DGT_ETRAFFIC_FILTERS } from "../src/lib/server/connectors/dgt-ettraffic.ts";

const parser = new DgtEtrafficParserV1();

function encodeProviderPayload(document) {
  const bytes = Buffer.from(JSON.stringify(document), "utf8");
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= 0x66;
  return Buffer.from(bytes).toString("base64");
}

function input(document, contentType = "text/plain; charset=utf-8") {
  return {
    rawRecordId: "00000000-0000-4000-8000-000000000001",
    sourceId: "dgt-ettraffic",
    payload: Buffer.from(encodeProviderPayload(document), "utf8"),
    contentType,
    fetchedAt: new Date("2026-12-03T10:00:00Z"),
    sourceUpdatedAt: null
  };
}

test("DGT eTraffic parser decodes Base64-XOR and extracts real feed fields", async () => {
  const result = await parser.parse(input({
    situationsRecords: [
      {
        id: "19401121",
        situationId: "15609080",
        tipoVialidad: "Carreteras convencionales",
        subtipoVialidad: "Advertencia",
        causa: "Accidente",
        subcausa: "Vehículo detenido",
        estado: "active",
        fechaInicio: "2026-12-03T09:52:21",
        nivelServicio: "Rojo",
        carretera: "PO-531",
        sentido: "positive",
        pkIni: 2.73,
        provinciaIni: "Pontevedra",
        municipioIni: "Pontevedra",
        geometria: JSON.stringify({ type: "Point", coordinates: [-8.65071, 42.45427] })
      },
      {
        id: "19401122",
        situationId: "15609081",
        causa: "Obras",
        subcausa: "Obras en la calzada",
        estado: "active",
        fechaInicio: "2026-12-03T09:45:00",
        carretera: "A-6",
        geometria: JSON.stringify({
          type: "LineString",
          coordinates: [[-5.7, 42.6], [-5.6, 42.7]]
        })
      }
    ]
  }));

  assert.equal(result.sourceItemCount, 2);
  assert.equal(result.records.length, 2);
  const accident = result.records.find((event) => event.externalId === "19401121");
  assert.ok(accident);
  assert.equal(accident.situationId, "15609080");
  assert.equal(accident.category, "ACCIDENT");
  assert.equal(accident.status, "ACTIVE");
  assert.deepEqual(accident.geometry, {
    type: "Point",
    coordinates: [-8.65071, 42.45427]
  });
  assert.equal(accident.roadName, "PO-531");
  assert.equal(accident.province, "Pontevedra");
  assert.equal(accident.municipality, "Pontevedra");
  // The source timestamp has no timezone; preserve it rather than inventing UTC.
  assert.equal(accident.sourceStartTime, "2026-12-03T09:52:21");
  assert.equal(accident.provenance.pkStart, 2.73);
  assert.equal(result.records.find((event) => event.externalId === "19401122")?.category, "ROADWORK");
});

test("DGT eTraffic parser retains unknown causes and warns about unmapped classifications", async () => {
  const result = await parser.parse(input({
    situationsRecords: [{
      id: "unknown-1",
      causa: "Otras incidencias",
      subcausa: "Vehículo detenido",
      estado: "active",
      geometria: JSON.stringify({ type: "Point", coordinates: [-3.7, 40.4] })
    }]
  }));
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].category, "UNKNOWN");
  assert.ok(result.warnings.some((warning) => warning.code === "UNMAPPED_CLASSIFICATION"));
});

test("DGT eTraffic parser rejects invalid ids and duplicate ids but preserves valid records", async () => {
  const result = await parser.parse(input({
    situationsRecords: [
      { id: "1", causa: "Accidente" },
      { id: "1", causa: "Obras" },
      { causa: "Accidente" },
      { id: "2", causa: "Accidente", geometria: "not-json" }
    ]
  }));
  assert.equal(result.records.length, 2);
  assert.equal(result.rejected.length, 2);
  assert.ok(result.warnings.some((warning) => warning.code === "INVALID_OR_UNSUPPORTED_GEOMETRY"));
});

test("DGT eTraffic parser rejects malformed Base64, invalid decoded JSON and wrong envelope", async () => {
  const base = input({ situationsRecords: [] });
  await assert.rejects(() => parser.parse({ ...base, payload: Buffer.from("not base64!") }), /valid Base64/);

  const invalidJson = Buffer.from(Buffer.from("{not json}", "utf8").map((byte) => byte ^ 0x66).toString("base64"));
  await assert.rejects(() => parser.parse({ ...base, payload: invalidJson }), /not valid JSON/);

  await assert.rejects(() => parser.parse(input({ records: [] })), /situationsRecords array/);
});

test("DGT eTraffic parser supports the endpoint's text and JSON response media types", async () => {
  assert.equal(parser.supports("text/plain; charset=utf-8"), true);
  assert.equal(parser.supports("application/json"), true);
  assert.equal(parser.supports("application/octet-stream"), true);
  assert.equal(parser.supports("application/rdf+xml"), false);
});

test("DGT eTraffic connector calls the direct endpoint with the full web filter contract", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let requestOptions;
  const rawBody = Buffer.from("provider-base64-response");
  globalThis.fetch = async (url, options) => {
    requestUrl = String(url);
    requestOptions = options;
    return new Response(rawBody, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  };
  try {
    const connector = new DgtEtrafficConnector();
    const capture = await connector.fetchLatest();
    assert.equal(requestUrl, "https://etraffic.dgt.es/etrafficWEB/api/cache/getFilteredData");
    assert.equal(requestOptions.method, "POST");
    assert.deepEqual(JSON.parse(requestOptions.body), DGT_ETRAFFIC_FILTERS);
    assert.deepEqual(capture.payload, rawBody);
    assert.match(capture.contentType, /text\/plain/);
    assert.equal(capture.metadata.httpStatus, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
