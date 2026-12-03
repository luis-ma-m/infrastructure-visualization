import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { getPool } from "../src/lib/server/db.ts";
import { normalizeDgtEtrafficCapture } from "../src/lib/server/normalization/normalize-dgt-ettraffic-capture.ts";
import { runSourceIngestion } from "../src/lib/server/ingestion/run-source-ingestion.ts";

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl, max: 5 }) : null;
const integration = { skip: !pool && "DATABASE_URL is required for DGT eTraffic PostGIS integration tests" };

after(async () => {
  if (pool) {
    await pool.end();
    await getPool().end();
  }
});

function providerPayload({ cause, subcause, status = "active", coordinates = [-3.7038, 40.4168], externalId = "integration-event" }) {
  const document = {
    situationsRecords: [{
      id: externalId,
      situationId: "integration-situation",
      causa: cause,
      subcausa: subcause,
      estado: status,
      fechaInicio: "2026-12-03T09:52:21",
      carretera: "A-1",
      provinciaIni: "Madrid",
      municipioIni: "Madrid",
      geometria: JSON.stringify({ type: "Point", coordinates })
    }]
  };
  const bytes = Buffer.from(JSON.stringify(document), "utf8");
  for (let index = 0; index < bytes.length; index++) bytes[index] ^= 0x66;
  return Buffer.from(bytes).toString("base64");
}

async function insertRawCapture(payload, fetchedAt, key) {
  const bytes = Buffer.from(payload, "utf8");
  const contentHash = createHash("sha256").update(bytes).digest("hex");
  const run = await pool.query(
    "INSERT INTO ingestion_runs (source_id, status) VALUES ('dgt-ettraffic', 'RUNNING') RETURNING id"
  );
  const raw = await pool.query(
    `INSERT INTO raw_records
      (source_id, ingestion_run_id, fetched_at, content_hash, content_type, payload_bytes, payload_text)
     VALUES ('dgt-ettraffic', $1, $2, $3, 'text/plain; charset=utf-8', $4, $5)
     RETURNING id, source_id, ingestion_run_id, payload_bytes, content_type, fetched_at,
       source_updated_at, content_hash, processing_status, parser_version`,
    [run.rows[0].id, fetchedAt, contentHash, bytes, bytes.toString("utf8")]
  );
  return { row: raw.rows[0], bytes, contentHash, key };
}

test("PostGIS integration: eTraffic raw bytes stay immutable; replay is idempotent and event changes append history", integration, async () => {
  const selected = await pool.query(
    "SELECT selected_for_new_incidents, enabled FROM data_sources WHERE id = 'dgt-ettraffic'"
  );
  assert.equal(selected.rows[0].selected_for_new_incidents, true);
  assert.equal(selected.rows[0].enabled, false, "normalization test must not require operational source activation");

  const first = await insertRawCapture(
    providerPayload({ cause: "Accidente", subcause: "Subcausa original" }),
    new Date("2026-12-03T10:00:00.000Z"),
    randomUUID()
  );
  const firstResult = await normalizeDgtEtrafficCapture(first.row);
  assert.equal(firstResult.eventsInserted, 1);
  assert.equal(firstResult.historySnapshotsInserted, 1);

  const firstStored = await pool.query(
    "SELECT payload_bytes, content_hash, processing_status FROM raw_records WHERE id = $1",
    [first.row.id]
  );
  assert.deepEqual(firstStored.rows[0].payload_bytes, first.bytes);
  assert.equal(firstStored.rows[0].content_hash, first.contentHash);
  assert.equal(firstStored.rows[0].processing_status, "PROCESSED");

  const replayRow = await pool.query(
    `SELECT id, source_id, ingestion_run_id, payload_bytes, content_type, fetched_at,
       source_updated_at, content_hash, processing_status, parser_version
     FROM raw_records WHERE id = $1`,
    [first.row.id]
  );
  const replay = await normalizeDgtEtrafficCapture(replayRow.rows[0]);
  assert.equal(replay.replayed, true);
  assert.equal(replay.eventsInserted, 0);
  assert.equal(replay.historySnapshotsInserted, 0);

  const second = await insertRawCapture(
    providerPayload({ cause: "Obras", subcause: "Subcausa revisada", coordinates: [-3.704, 40.417] }),
    new Date("2026-12-03T10:01:00.000Z"),
    randomUUID()
  );
  const secondResult = await normalizeDgtEtrafficCapture(second.row);
  assert.equal(secondResult.eventsInserted, 0);
  assert.equal(secondResult.eventsUpdated, 1);
  assert.equal(secondResult.historySnapshotsInserted, 1);

  const current = await pool.query(
    `SELECT id, source_id, raw_record_id, category, provenance, ST_AsGeoJSON(geometry)::jsonb AS geometry
     FROM road_events WHERE source_id = 'dgt-ettraffic' AND external_id = 'integration-event'`
  );
  assert.equal(current.rowCount, 1, "same source event must be updated, not duplicated");
  assert.equal(current.rows[0].category, "ROADWORK");
  assert.equal(current.rows[0].raw_record_id, second.row.id);
  assert.equal(current.rows[0].provenance.rawContentHash, second.contentHash);
  assert.equal(current.rows[0].provenance.sourceId, "dgt-ettraffic");

  const history = await pool.query(
    `SELECT raw_record_id, normalized_snapshot
     FROM road_event_history WHERE road_event_id = $1 ORDER BY recorded_at, id`,
    [current.rows[0].id]
  );
  assert.equal(history.rowCount, 2, "one immutable normalized snapshot per distinct raw capture");
  assert.deepEqual(history.rows.map((item) => item.raw_record_id), [first.row.id, second.row.id]);
  assert.equal(history.rows[0].normalized_snapshot.contentHash, first.contentHash);
  assert.equal(history.rows[1].normalized_snapshot.contentHash, second.contentHash);

  await assert.rejects(
    () => pool.query("UPDATE raw_records SET payload_bytes = $2 WHERE id = $1", [first.row.id, Buffer.from("tampered")]),
    /Original raw record content and provenance are immutable/
  );
  const stillOriginal = await pool.query(
    "SELECT payload_bytes, content_hash FROM raw_records WHERE id = $1",
    [first.row.id]
  );
  assert.deepEqual(stillOriginal.rows[0].payload_bytes, first.bytes);
  assert.equal(stillOriginal.rows[0].content_hash, first.contentHash);
});

test("PostGIS integration: eTraffic events cannot reference another provider's raw capture", integration, async () => {
  const bytes = Buffer.from(JSON.stringify({ cameras: [] }));
  const hash = createHash("sha256").update(bytes).digest("hex");
  const raw = await pool.query(
    `INSERT INTO raw_records (source_id, content_hash, content_type, payload_bytes)
     VALUES ('dgt-cameras', $1, 'application/json', $2) RETURNING id`,
    [hash, bytes]
  );
  await assert.rejects(
    () => pool.query(
      `INSERT INTO road_events (source_id, raw_record_id, category, parser_version)
       VALUES ('dgt-ettraffic', $1, 'UNKNOWN', 'dgt-ettraffic-json-v1')`,
      [raw.rows[0].id]
    ),
    (error) => error?.code === "23503" &&
      error?.constraint === "road_events_source_raw_same_source_fkey"
  );
});


test("PostGIS integration: eTraffic ingestion run stays RUNNING until normalization is committed", integration, async () => {
  const prior = await pool.query("SELECT enabled FROM data_sources WHERE id = 'dgt-ettraffic'");
  await pool.query("UPDATE data_sources SET enabled = true WHERE id = 'dgt-ettraffic'");
  try {
    const payload = providerPayload({ cause: "Accidente", subcause: "Pipeline lifecycle", externalId: `lifecycle-${randomUUID()}` });
    const capture = await runSourceIngestion({
      sourceId: "dgt-ettraffic",
      fetchLatest: async () => ({
        payload: Buffer.from(payload, "utf8"),
        contentType: "text/plain; charset=utf-8",
        fetchedAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        sourceUpdatedAt: null,
        metadata: { provider: "integration-test" }
      })
    }, `ci-ettraffic-lifecycle-${randomUUID()}`);

    const capturedRun = await pool.query(
      "SELECT status, finished_at FROM ingestion_runs WHERE id = $1",
      [capture.runId]
    );
    assert.equal(capturedRun.rows[0].status, "RUNNING");
    assert.equal(capturedRun.rows[0].finished_at, null);

    const raw = await pool.query(
      `SELECT id, source_id, ingestion_run_id, payload_bytes, content_type, fetched_at,
         source_updated_at, content_hash, processing_status, parser_version
       FROM raw_records WHERE id = $1`,
      [capture.rawRecordId]
    );
    assert.equal(raw.rows[0].processing_status, "PENDING");
    const normalized = await normalizeDgtEtrafficCapture(raw.rows[0]);
    assert.equal(normalized.eventsInserted, 1);

    const completedRun = await pool.query(
      "SELECT status, finished_at FROM ingestion_runs WHERE id = $1",
      [capture.runId]
    );
    assert.equal(completedRun.rows[0].status, "SUCCEEDED");
    assert.ok(completedRun.rows[0].finished_at);
  } finally {
    await pool.query("UPDATE data_sources SET enabled = $1 WHERE id = 'dgt-ettraffic'", [prior.rows[0].enabled]);
  }
});
