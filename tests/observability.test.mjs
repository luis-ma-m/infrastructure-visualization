import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { deriveSourceStatus, sourceStaleAfterSeconds } from "../src/lib/server/observability-state.ts";
import { refreshAlertStates } from "../workers/alert-state.mjs";
import { GET as getSources } from "../src/app/api/v1/observability/sources/route.ts";
import { GET as getRuns } from "../src/app/api/v1/observability/runs/route.ts";
import { GET as getAlerts } from "../src/app/api/v1/observability/alerts/route.ts";
import { getPool } from "../src/lib/server/db.ts";


const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl, max: 4 }) : null;
const postgresTest = { skip: pool ? false : "DATABASE_URL is required for PostgreSQL observability integration tests" };

after(async () => { if (pool) await pool.end(); });

const base = {
  enabled: true, processingJobs: 0, runningIngestionRuns: 0, consecutiveFailures: 0,
  lastProcessedCaptureAt: "2026-12-02T15:00:00Z", intervalSeconds: 300,
  failedJobs: 0, rejectedRecords24h: 0
};

test("source status prioritizes disabled, processing, failure, stale and degraded states", () => {
  const now = Date.parse("2026-12-02T15:10:00Z");
  assert.equal(deriveSourceStatus({ ...base, enabled: false, consecutiveFailures: 5 }, now), "DISABLED");
  assert.equal(deriveSourceStatus({ ...base, processingJobs: 1, consecutiveFailures: 4 }, now), "PROCESSING");
  assert.equal(deriveSourceStatus({ ...base, consecutiveFailures: 3 }, now), "FAILED");
  assert.equal(deriveSourceStatus({ ...base, lastProcessedCaptureAt: "2026-12-02T14:49:00Z" }, now), "STALE");
  assert.equal(deriveSourceStatus({ ...base, failedJobs: 1 }, now), "DEGRADED");
  assert.equal(deriveSourceStatus(base, now), "HEALTHY");
  assert.equal(deriveSourceStatus({ ...base, lastProcessedCaptureAt: null }, now), "PENDING");
  assert.equal(deriveSourceStatus({
    ...base, lastProcessedCaptureAt: null, scheduleEnabled: true,
    nextRunAt: "2026-12-02T14:59:00Z"
  }, now), "STALE");
  assert.equal(deriveSourceStatus({
    ...base, lastProcessedCaptureAt: null, scheduleEnabled: true,
    nextRunAt: "2026-12-02T15:09:00Z"
  }, now), "PENDING");
});

test("source freshness threshold has a ten-minute floor", () => {
  assert.equal(sourceStaleAfterSeconds(300), 600);
  assert.equal(sourceStaleAfterSeconds(3600), 7200);
  assert.equal(sourceStaleAfterSeconds(null), null);
  assert.equal(sourceStaleAfterSeconds(0), null);
});

test("observability routes are bounded and do not select raw payloads or credentials", async () => {
  const [sources, runs, alerts] = await Promise.all([
    readFile(new URL("../src/app/api/v1/observability/sources/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/app/api/v1/observability/runs/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/app/api/v1/observability/alerts/route.ts", import.meta.url), "utf8")
  ]);
  assert.match(sources, /limit must be an integer/);
  assert.match(sources, /sourceStaleAfterSeconds/);
  assert.match(runs, /LIMIT \$\$\{values\.length \+ 1\} OFFSET/);
  assert.match(runs, /runs\.source_id = \$/);
  assert.match(runs, /runs\.process_type = \$/);
  assert.match(alerts, /status must be ACTIVE, RESOLVED or ALL/);
  assert.match(alerts, /LIMIT \$\$\{values\.length \+ 1\} OFFSET/);
  for (const route of [sources, runs, alerts]) {
    assert.doesNotMatch(route, /payload_bytes|payload_text|payload_json|INGESTION_API_TOKEN|DATABASE_URL/);
  }
  assert.match(runs, /detailed diagnostics are restricted/);
  assert.match(sources, /detailed diagnostics are restricted/);
});

test("PostgreSQL observability: alert detection, deduplication and resolution use the production worker evaluator", postgresTest, async () => {
  const client = await pool.connect();
  const sourceId = `obs-${randomUUID()}`;
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO data_sources (id, name, provider, access_kind, polling_interval_seconds, enabled, integration_status)
       VALUES ($1, 'Observability integration fixture', 'CI', 'OPEN_DATA', 60, true, 'ACTIVE')`,
      [sourceId]
    );
    await client.query(
      `INSERT INTO source_process_schedules (source_id, process_type, enabled, interval_seconds, next_run_at)
       VALUES ($1, 'CAPTURE', true, 60, now() - interval '30 minutes')`,
      [sourceId]
    );

    const successfulJob = await client.query(
      `INSERT INTO source_process_jobs
        (source_id, process_type, idempotency_key, status, records_accepted, records_rejected, created_at, finished_at)
       VALUES ($1, 'CAPTURE', $2, 'SUCCEEDED', 80, 20, now() - interval '1 minute', now())
       RETURNING id`,
      [sourceId, `${sourceId}:baseline`]
    );
    const failedIds = [];
    for (let index = 0; index < 3; index += 1) {
      const failed = await client.query(
        `INSERT INTO source_process_jobs
          (source_id, process_type, idempotency_key, status, attempts, created_at, finished_at)
         VALUES ($1, 'CAPTURE', $2, 'DEAD', 3, now() + interval '1 second', now())
         RETURNING id`,
        [sourceId, `${sourceId}:failed:${index}`]
      );
      failedIds.push(failed.rows[0].id);
    }

    const stalled = await client.query(
      `INSERT INTO source_process_jobs
        (source_id, process_type, idempotency_key, status, attempts, locked_until)
       VALUES ($1, 'CAPTURE', $2, 'PROCESSING', 1, now() - interval '2 minutes')
       RETURNING id`,
      [sourceId, `${sourceId}:stalled`]
    );

    const payload = Buffer.from("observability-test-capture");
    const hash = createHash("sha256").update(payload).digest("hex");
    await client.query(
      `INSERT INTO raw_records
        (source_id, content_hash, content_type, payload_bytes, processing_status, fetched_at)
       VALUES ($1, $2, 'application/octet-stream', $3, 'PROCESSED', now() - interval '30 minutes')`,
      [sourceId, hash, payload]
    );

    await refreshAlertStates(client);
    let alerts = await client.query(
      "SELECT alert_type, status, occurrences FROM source_alert_states WHERE source_id = $1 ORDER BY alert_type",
      [sourceId]
    );
    assert.deepEqual(alerts.rows.map((row) => row.alert_type), [
      "HIGH_REJECTION_RATE", "PROCESSING_STALLED", "REPEATED_FAILURES", "STALE_SOURCE"
    ]);
    assert.ok(alerts.rows.every((row) => row.status === "ACTIVE" && row.occurrences === 1));

    await refreshAlertStates(client);
    alerts = await client.query(
      "SELECT alert_type, status, occurrences FROM source_alert_states WHERE source_id = $1",
      [sourceId]
    );
    assert.equal(alerts.rowCount, 4);
    assert.ok(alerts.rows.every((row) => row.status === "ACTIVE" && row.occurrences === 2));

    await client.query("UPDATE source_process_jobs SET status = 'SUCCEEDED' WHERE id = ANY($1::uuid[])", [failedIds]);
    await client.query("UPDATE source_process_jobs SET status = 'SUCCEEDED', locked_until = NULL WHERE id = $1", [stalled.rows[0].id]);
    await client.query("UPDATE source_process_jobs SET records_accepted = 100, records_rejected = 0 WHERE id = $1", [successfulJob.rows[0].id]);
    await client.query("UPDATE data_sources SET polling_interval_seconds = 3600 WHERE id = $1", [sourceId]);
    await client.query("UPDATE source_process_schedules SET interval_seconds = 3600, next_run_at = now() + interval '1 hour' WHERE source_id = $1 AND process_type = 'CAPTURE'", [sourceId]);
    await refreshAlertStates(client);

    alerts = await client.query(
      "SELECT alert_type, status FROM source_alert_states WHERE source_id = $1",
      [sourceId]
    );
    assert.equal(alerts.rowCount, 4);
    assert.ok(alerts.rows.every((row) => row.status === "RESOLVED"));
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
});

test("PostgreSQL observability: source and execution filters paginate deterministically", postgresTest, async () => {
  const client = await pool.connect();
  const sourceId = `obs-page-${randomUUID()}`;
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO data_sources (id, name, provider, access_kind, enabled, integration_status)
       VALUES ($1, 'Observability pagination fixture', 'CI', 'OPEN_DATA', true, 'ACTIVE')`,
      [sourceId]
    );
    for (const [index, status] of ["FAILED", "FAILED", "SUCCEEDED"].entries()) {
      await client.query(
        `INSERT INTO source_process_jobs (source_id, process_type, idempotency_key, status, created_at)
         VALUES ($1, 'CAPTURE', $2, $3, now() + make_interval(secs => $4))`,
        [sourceId, `${sourceId}:page:${index}`, status, index]
      );
    }
    const count = await client.query(
      "SELECT COUNT(*)::int AS total FROM source_process_jobs WHERE source_id = $1 AND status = $2",
      [sourceId, "FAILED"]
    );
    const page = await client.query(
      `SELECT id, status FROM source_process_jobs
       WHERE source_id = $1 AND status = $2
       ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`,
      [sourceId, "FAILED", 1, 1]
    );
    assert.equal(count.rows[0].total, 2);
    assert.equal(page.rowCount, 1);
    assert.equal(page.rows[0].status, "FAILED");

    await client.query(
      `INSERT INTO source_alert_states (source_id, alert_type, fingerprint, status)
       VALUES
         ($1, 'REPEATED_FAILURES', 'active-page-1', 'ACTIVE'),
         ($1, 'STALE_SOURCE', 'active-page-2', 'ACTIVE'),
         ($1, 'PROCESSING_STALLED', 'resolved-page', 'RESOLVED')`,
      [sourceId]
    );
    const activeCount = await client.query(
      "SELECT COUNT(*)::int AS total FROM source_alert_states WHERE source_id = $1 AND status = $2",
      [sourceId, "ACTIVE"]
    );
    const activePage = await client.query(
      `SELECT alert_type, status FROM source_alert_states
       WHERE source_id = $1 AND status = $2
       ORDER BY last_seen_at DESC, id DESC LIMIT $3 OFFSET $4`,
      [sourceId, "ACTIVE", 1, 1]
    );
    assert.equal(activeCount.rows[0].total, 2);
    assert.equal(activePage.rowCount, 1);
    assert.equal(activePage.rows[0].status, "ACTIVE");
    await client.query("ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
});


test("PostgreSQL observability HTTP handlers apply filters, pagination and response redaction", postgresTest, async () => {
  const client = await pool.connect();
  const sourceId = `obs-api-${randomUUID()}`;
  try {
    await client.query(
      `INSERT INTO data_sources (id, name, provider, access_kind, polling_interval_seconds, enabled, integration_status)
       VALUES ($1, 'Observability API fixture', 'CI', 'OPEN_DATA', 300, true, 'ACTIVE')`,
      [sourceId]
    );
    for (let index = 0; index < 2; index += 1) {
      await client.query(
        `INSERT INTO source_process_jobs
          (source_id, process_type, idempotency_key, status, attempts, started_at, finished_at, last_error)
         VALUES ($1, 'CAPTURE', $2, 'FAILED', 1, now() + make_interval(secs => $3), now(), 'Bearer ci-observability-secret')`,
        [sourceId, `${sourceId}:failed:${index}`, index]
      );
    }
    await client.query(
      `INSERT INTO source_alert_states (source_id, alert_type, fingerprint, status, details)
       VALUES
         ($1, 'REPEATED_FAILURES', 'api-active-1', 'ACTIVE', '{"consecutiveFailures":3}'),
         ($1, 'STALE_SOURCE', 'api-active-2', 'ACTIVE', '{"ageSeconds":900}'),
         ($1, 'PROCESSING_STALLED', 'api-resolved', 'RESOLVED', '{"stalledJobs":1}')`,
      [sourceId]
    );

    const sourceResponse = await getSources(new Request(
      `http://localhost/api/v1/observability/sources?sourceId=${sourceId}&status=DEGRADED&limit=1&offset=0`
    ));
    assert.equal(sourceResponse.status, 200);
    const sourceBody = await sourceResponse.json();
    assert.equal(sourceBody.data.length, 1);
    assert.equal(sourceBody.data[0].id, sourceId);
    assert.equal(sourceBody.data[0].status, "DEGRADED");
    assert.equal(sourceBody.data[0].lastError, "Latest attempt failed; detailed diagnostics are restricted.");

    const runResponse = await getRuns(new Request(
      `http://localhost/api/v1/observability/runs?sourceId=${sourceId}&processType=CAPTURE&status=FAILED&limit=1&offset=1`
    ));
    assert.equal(runResponse.status, 200);
    const runBody = await runResponse.json();
    assert.equal(runBody.data.length, 1);
    assert.equal(runBody.pagination.total, 2);
    assert.equal(runBody.pagination.hasMore, false);
    assert.equal(runBody.data[0].lastError, "Execution failed; detailed diagnostics are restricted.");

    const alertResponse = await getAlerts(new Request(
      `http://localhost/api/v1/observability/alerts?sourceId=${sourceId}&status=ACTIVE&limit=1&offset=1`
    ));
    assert.equal(alertResponse.status, 200);
    const alertBody = await alertResponse.json();
    assert.equal(alertBody.data.length, 1);
    assert.equal(alertBody.pagination.total, 2);
    assert.equal(alertBody.data[0].status, "ACTIVE");

    const invalidLimit = await getRuns(new Request(
      `http://localhost/api/v1/observability/runs?sourceId=${sourceId}&limit=1000`
    ));
    assert.equal(invalidLimit.status, 400);

    const serialized = JSON.stringify({ sourceBody, runBody, alertBody });
    assert.doesNotMatch(serialized, /ci-observability-secret|payload_bytes|payload_text|payload_json|INGESTION_API_TOKEN|DATABASE_URL/);
  } finally {
    await client.query("DELETE FROM source_alert_states WHERE source_id = $1", [sourceId]);
    await client.query("DELETE FROM source_process_jobs WHERE source_id = $1", [sourceId]);
    await client.query("DELETE FROM data_sources WHERE id = $1", [sourceId]);
    client.release();
  }
});

after(async () => { if (databaseUrl) await getPool().end(); });
