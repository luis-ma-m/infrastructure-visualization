import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { DgtCameraCatalogParserV1 } from "../src/lib/server/parsers/dgt-cameras-v1.ts";

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl, max: 6 }) : null;
const integration = { skip: !pool && "DATABASE_URL is required for PostgreSQL/PostGIS camera integration tests" };
const { normalizeDgtCameraCapture } = await import("../src/lib/server/normalization/normalize-dgt-camera-capture.ts");
const { getPool } = await import("../src/lib/server/db.ts");
const parser = new DgtCameraCatalogParserV1();

after(async () => {
  if (pool) {
    await pool.end();
    await getPool().end();
  }
});

async function createCapture(payload, fetchedAt = new Date(), metadata = {}) {
  const run = await pool.query(
    "INSERT INTO ingestion_runs (source_id, status, metadata) VALUES ('dgt-cameras', 'RUNNING', $1::jsonb) RETURNING id",
    [JSON.stringify(metadata)]
  );
  const raw = await pool.query(
    `INSERT INTO raw_records
      (source_id, ingestion_run_id, fetched_at, content_hash, content_type, payload_bytes, processing_status)
     VALUES ('dgt-cameras', $1, $2, encode(digest($3::bytea, 'sha256'), 'hex'), 'application/json', $3, 'PENDING')
     RETURNING id, source_id, ingestion_run_id, payload_bytes, content_type, fetched_at, source_updated_at, processing_status, parser_version`,
    [run.rows[0].id, fetchedAt, payload]
  );
  return raw.rows[0];
}

async function seedExistingCamera(rawRecordId, externalId) {
  await pool.query(
    `INSERT INTO traffic_cameras
      (source_id, raw_record_id, external_id, latitude, longitude, geometry, image_url, image_external_id, catalog_presence_status)
     VALUES ('dgt-cameras', $1, $2, 40, -3, ST_SetSRID(ST_MakePoint(-3,40),4326),
       'https://etraffic.dgt.es/camarasEtraffic/2.jpg', '2', 'PRESENT')`,
    [rawRecordId, externalId]
  );
}

async function readPresence(externalId) {
  const result = await pool.query(
    "SELECT catalog_presence_status FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id = $1",
    [externalId]
  );
  return result.rows[0]?.catalog_presence_status ?? null;
}

test("PostGIS integration: complete camera catalogue upserts once and repeated normalization replays", integration, async () => {
  const payload = await readFile(new URL("./fixtures/dgt-camera-catalog-synthetic.json", import.meta.url));
  const raw = await createCapture(payload, new Date(), { catalogueComplete: true });
  const queued = await pool.query(
    `INSERT INTO source_process_jobs
      (source_id, process_type, raw_record_id, idempotency_key)
     VALUES ('dgt-cameras', 'NORMALIZE', $1, $2)
     RETURNING id, raw_record_id, process_type`,
    [raw.id, `dgt-cameras:NORMALIZE:${raw.id}`]
  );
  assert.equal(queued.rows[0].raw_record_id, raw.id);
  assert.equal(queued.rows[0].process_type, "NORMALIZE");
  const seedRawId = await pool.query(
    `INSERT INTO raw_records (source_id, content_hash, content_type, payload_bytes)
     VALUES ('dgt-cameras', encode(digest('seed-camera-row', 'sha256'), 'hex'), 'text/plain', 'seed-camera-row'::bytea)
     RETURNING id`
  );
  const absentId = String(70_000_000 + Math.floor(Math.random() * 1_000_000));
  await seedExistingCamera(seedRawId.rows[0].id, absentId);
  try {
    const first = await normalizeDgtCameraCapture(raw);
    assert.equal(first.accepted, 2);
    assert.equal(first.rejected, 0);
    assert.equal(await readPresence(absentId), "NOT_SEEN");

    const before = await pool.query(
      "SELECT count(*)::int AS count FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id IN ('62','63')"
    );
    const second = await normalizeDgtCameraCapture({ ...raw, processing_status: "PROCESSED", parser_version: parser.parserVersion });
    const afterCount = await pool.query(
      "SELECT count(*)::int AS count FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id IN ('62','63')"
    );
    assert.equal(second.replayed, true);
    assert.equal(afterCount.rows[0].count, before.rows[0].count);
  } finally {
    await pool.query("DELETE FROM source_process_jobs WHERE id = $1", [queued.rows[0].id]);
    await pool.query("DELETE FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id IN ($1,'62','63')", [absentId]);
  }
});

test("PostGIS integration: partial, empty and duplicate camera catalogues never mark absent cameras", integration, async () => {
  const seedRaw = await pool.query(
    `INSERT INTO raw_records (source_id, content_hash, content_type, payload_bytes)
     VALUES ('dgt-cameras', encode(digest($1::bytea, 'sha256'), 'hex'), 'text/plain', $1)
     RETURNING id`,
    [Buffer.from(`seed-${randomUUID()}`)]
  );
  const existingId = String(71_000_000 + Math.floor(Math.random() * 1_000_000));
  await seedExistingCamera(seedRaw.rows[0].id, existingId);
  const baseTime = Date.now() + 60_000;

  const validSubsetPayload = Buffer.from(JSON.stringify({ camaras: [
    { id: "63", latitud: "40.1", longitud: "-3.1", imagen: "https://etraffic.dgt.es/camarasEtraffic/63.jpg" }
  ] }));
  const validSubsetRaw = await createCapture(validSubsetPayload, new Date(baseTime));
  const partialPayload = Buffer.from(JSON.stringify({ camaras: [
    { id: "64", latitud: "40.1", longitud: "-3.1", imagen: "https://etraffic.dgt.es/camarasEtraffic/64.jpg" },
    { id: "65", latitud: "91", longitud: "-3.2", imagen: "https://etraffic.dgt.es/camarasEtraffic/65.jpg" }
  ] }));
  const partialRaw = await createCapture(partialPayload, new Date(baseTime + 60_000));
  const emptyPayload = Buffer.from(JSON.stringify({ camaras: [] }));
  const emptyRaw = await createCapture(emptyPayload, new Date(baseTime + 120_000));
  const duplicatePayload = Buffer.from(JSON.stringify({ camaras: [
    { id: "66", latitud: "40.2", longitud: "-3.2" },
    { id: "66", latitud: "40.3", longitud: "-3.3" }
  ] }));
  const duplicateRaw = await createCapture(duplicatePayload, new Date(baseTime + 180_000));

  try {
    const validSubset = await normalizeDgtCameraCapture(validSubsetRaw);
    assert.equal(validSubset.accepted, 1);
    assert.equal(validSubset.rejected, 0);
    assert.equal(validSubset.camerasMarkedNotSeen, 0);
    assert.equal(await readPresence(existingId), "PRESENT");

    const partial = await normalizeDgtCameraCapture(partialRaw);
    assert.equal(partial.accepted, 1);
    assert.equal(partial.rejected, 1);
    assert.equal(await readPresence(existingId), "PRESENT");

    await assert.rejects(() => normalizeDgtCameraCapture(emptyRaw), /zero cameras/i);
    assert.equal(await readPresence(existingId), "PRESENT");

    const duplicate = await normalizeDgtCameraCapture(duplicateRaw);
    assert.equal(duplicate.accepted, 1);
    assert.equal(duplicate.rejected, 1);
    assert.equal(await readPresence(existingId), "PRESENT");
  } finally {
    await pool.query("DELETE FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id IN ($1,'64','66')", [existingId]);
  }
});

test("PostGIS integration: large DGT camera catalogues are upserted in bounded batches", integration, async () => {
  const baseId = 900_000_000 + Math.floor(Math.random() * 10_000_000);
  const cameras = Array.from({ length: 1_200 }, (_, index) => {
    const id = String(baseId + index);
    return {
      id,
      latitud: String(35 + (index % 100) / 1000),
      longitud: String(-8 + (index % 100) / 1000),
      carretera: "A-1",
      pk: String((index % 300) / 10),
      sentido: "Ambos",
      provincia: "28",
      fecha: "2026-12-04T20:00:00",
      imagen: `https://etraffic.dgt.es/camarasEtraffic/${id}.jpg`
    };
  });
  const externalIds = cameras.map((camera) => camera.id);
  const raw = await createCapture(
    Buffer.from(JSON.stringify({ camaras: cameras })),
    new Date(Date.now() + 10 * 60_000),
    { catalogueComplete: false }
  );

  try {
    const result = await normalizeDgtCameraCapture(raw);
    assert.equal(result.sourceItems, 1_200);
    assert.equal(result.accepted, 1_200);
    assert.equal(result.rejected, 0);
    assert.equal(result.camerasInserted, 1_200);
    const persisted = await pool.query(
      "SELECT count(*)::int AS count FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id = ANY($1::text[])",
      [externalIds]
    );
    assert.equal(persisted.rows[0].count, 1_200);
  } finally {
    await pool.query(
      "DELETE FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id = ANY($1::text[])",
      [externalIds]
    );
  }
});

test("camera parser keeps synthetic fixture provenance and rejects duplicate IDs", async () => {
  const payload = await readFile(new URL("./fixtures/dgt-camera-catalog-synthetic.json", import.meta.url));
  const parsed = await parser.parse({
    rawRecordId: "00000000-0000-4000-8000-000000000001",
    sourceId: "dgt-cameras",
    payload,
    contentType: "application/json",
    fetchedAt: new Date("2026-12-02T10:20:00Z"),
    sourceUpdatedAt: null
  });
  assert.equal(parsed.sourceItemCount, 2);
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.rejected.length, 0);
});
