import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { runSourceIngestion, CaptureInProgressError } from "../src/lib/server/ingestion/run-source-ingestion.ts";
import { getPool } from "../src/lib/server/db.ts";

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl, max: 5 }) : null;
const integration = { skip: !pool && "DATABASE_URL is required for PostgreSQL ingestion idempotency tests" };

after(async () => {
  if (pool) {
    await pool.end();
    await getPool().end();
  }
});

function connector(sourceId, fetchLatest) {
  return { sourceId, fetchLatest };
}

function capture(payload = "mock-provider-payload") {
  return {
    payload: Buffer.from(payload),
    contentType: "application/octet-stream",
    fetchedAt: new Date(),
    sourceUpdatedAt: null,
    metadata: { provider: "integration-test" }
  };
}

async function withCameraSourceEnabled(run) {
  const prior = await pool.query("SELECT enabled FROM data_sources WHERE id = 'dgt-cameras'");
  assert.equal(prior.rowCount, 1);
  await pool.query("UPDATE data_sources SET enabled = true WHERE id = 'dgt-cameras'");
  try {
    return await run();
  } finally {
    await pool.query("UPDATE data_sources SET enabled = $1 WHERE id = 'dgt-cameras'", [prior.rows[0].enabled]);
  }
}

test("PostgreSQL integration: concurrent capture requests and retry after persisted-response timeout fetch only once", integration, async () => {
  await withCameraSourceEnabled(async () => {
    const key = `ci-idempotency-${randomUUID()}`;
    let calls = 0;
    const source = connector("dgt-cameras", async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 120));
      return capture(key);
    });

    const firstPromise = runSourceIngestion(source, key);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await assert.rejects(
      () => runSourceIngestion(source, key),
      (error) => error instanceof CaptureInProgressError
    );
    const first = await firstPromise;
    assert.equal(first.replayed, undefined);

    // Simulates the client timing out after the DB commit but before it receives the response.
    const retry = await runSourceIngestion(source, key);
    assert.equal(retry.replayed, true);
    assert.equal(retry.rawRecordId, first.rawRecordId);
    assert.equal(calls, 1);

    const stored = await pool.query(
      `SELECT status, raw_record_id, response
       FROM source_capture_requests WHERE source_id = 'dgt-cameras' AND idempotency_key = $1`,
      [key]
    );
    assert.equal(stored.rows[0].status, "SUCCEEDED");
    assert.equal(stored.rows[0].raw_record_id, first.rawRecordId);
    assert.equal(stored.rows[0].response.contentHash, first.contentHash);
  });
});

test("PostgreSQL integration: provider errors mark the attempt failed and the same key can retry", integration, async () => {
  await withCameraSourceEnabled(async () => {
    const key = `ci-provider-retry-${randomUUID()}`;
    let calls = 0;
    const source = connector("dgt-cameras", async () => {
      calls += 1;
      if (calls === 1) throw new Error("Mock provider returned HTTP 503");
      return capture(key);
    });

    await assert.rejects(() => runSourceIngestion(source, key), /HTTP 503/);
    const failed = await pool.query(
      "SELECT status, last_error FROM source_capture_requests WHERE source_id = 'dgt-cameras' AND idempotency_key = $1",
      [key]
    );
    assert.equal(failed.rows[0].status, "FAILED");
    assert.match(failed.rows[0].last_error, /HTTP 503/);

    const retried = await runSourceIngestion(source, key);
    assert.equal(retried.replayed, undefined);
    assert.equal(calls, 2);
    const succeeded = await pool.query(
      "SELECT status, raw_record_id FROM source_capture_requests WHERE source_id = 'dgt-cameras' AND idempotency_key = $1",
      [key]
    );
    assert.equal(succeeded.rows[0].status, "SUCCEEDED");
    assert.equal(succeeded.rows[0].raw_record_id, retried.rawRecordId);
  });
});

test("PostgreSQL integration: database foreign-key errors stop capture before contacting the provider", integration, async () => {
  let calls = 0;
  const source = connector(`missing-source-${randomUUID()}`, async () => {
    calls += 1;
    return capture();
  });
  await assert.rejects(
    () => runSourceIngestion(source, `ci-db-error-${randomUUID()}`),
    (error) => error?.code === "23503"
  );
  assert.equal(calls, 0);
});
