import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";

const { Pool, Client } = pg;
const databaseUrl = process.env.DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl, max: 8 }) : null;
const integration = { skip: !pool && "DATABASE_URL is required for PostgreSQL/PostGIS integration tests" };

after(async () => { await pool?.end(); });

async function rawCapture(sourceId, payloadText) {
  const payload = Buffer.from(payloadText);
  const hash = createHash("sha256").update(payload).digest("hex");
  const result = await pool.query(
    "INSERT INTO raw_records (source_id, content_hash, content_type, payload_bytes) VALUES ($1, $2, 'application/json', $3) RETURNING id",
    [sourceId, hash, payload]
  );
  return result.rows[0].id;
}

test("PostGIS integration: concurrent capture requests share one idempotency reservation and replay persisted output", integration, async () => {
  const sourceId = "osm";
  const key = `ci-capture-${randomUUID()}`;
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const [a, b] = await Promise.all([pool.connect(), pool.connect()]);
  let inserted;
  try {
    const insert = (client, owner) => client.query(
      `INSERT INTO source_capture_requests
        (source_id, idempotency_key, status, owner_token, lease_expires_at)
       VALUES ($1, $2, 'RUNNING', $3, now() + interval '10 minutes')
       ON CONFLICT (source_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [sourceId, key, owner]
    );
    const claims = await Promise.all([insert(a, ownerA), insert(b, ownerB)]);
    assert.equal(claims.reduce((sum, result) => sum + result.rowCount, 0), 1);

    const run = await pool.query(
      "INSERT INTO ingestion_runs (source_id, status) VALUES ($1, 'RUNNING') RETURNING id",
      [sourceId]
    );
    const rawId = await rawCapture(sourceId, `capture-${key}`);
    const response = {
      runId: run.rows[0].id,
      rawRecordId: rawId,
      sourceId,
      contentHash: createHash("sha256").update(Buffer.from(`capture-${key}`)).digest("hex")
    };
    const persisted = await pool.query(
      `UPDATE source_capture_requests
       SET status = 'SUCCEEDED', ingestion_run_id = $3, raw_record_id = $4,
           response = $5::jsonb, updated_at = now()
       WHERE source_id = $1 AND idempotency_key = $2
       RETURNING id`,
      [sourceId, key, run.rows[0].id, rawId, JSON.stringify(response)]
    );
    assert.equal(persisted.rowCount, 1);

    const replay = await pool.query(
      "SELECT status, raw_record_id, response FROM source_capture_requests WHERE source_id = $1 AND idempotency_key = $2",
      [sourceId, key]
    );
    assert.equal(replay.rows[0].status, "SUCCEEDED");
    assert.equal(replay.rows[0].raw_record_id, rawId);
    assert.equal(replay.rows[0].response.rawRecordId, rawId);
    const rawCount = await pool.query(
      "SELECT count(*)::int AS count FROM raw_records WHERE source_id = $1 AND content_hash = $2",
      [sourceId, response.contentHash]
    );
    assert.equal(rawCount.rows[0].count, 1);
  } finally {
    a.release();
    b.release();
  }
});

test("PostgreSQL integration: only the current lease token can renew, recover or complete a job", integration, async () => {
  const sourceId = "osm";
  const processType = "CAPTURE";
  const key = `ci-lease-${randomUUID()}`;
  const job = await pool.query(
    "INSERT INTO source_process_jobs (source_id, process_type, idempotency_key) VALUES ($1, $2, $3) RETURNING id",
    [sourceId, processType, key]
  );
  const jobId = job.rows[0].id;
  const tokenA = randomUUID();
  const tokenB = randomUUID();
  const clientA = await pool.connect();
  const clientB = await pool.connect();
  try {
    const acquire = (client, token, owner) => client.query(
      `INSERT INTO source_process_leases
        (source_id, process_type, locked_by, lease_token, locked_until, heartbeat_at, job_id)
       VALUES ($1, $2, $3, $4, now() + interval '60 seconds', now(), $5)
       ON CONFLICT (source_id, process_type) DO UPDATE
       SET locked_by = EXCLUDED.locked_by, lease_token = EXCLUDED.lease_token,
           locked_until = EXCLUDED.locked_until, heartbeat_at = now(), job_id = EXCLUDED.job_id
       WHERE source_process_leases.locked_until < now()
       RETURNING lease_token`,
      [sourceId, processType, owner, token, jobId]
    );
    const claims = await Promise.all([
      acquire(clientA, tokenA, "worker-a"),
      acquire(clientB, tokenB, "worker-b")
    ]);
    assert.equal(claims.reduce((sum, result) => sum + result.rowCount, 0), 1);
    const winnerToken = claims[0].rowCount ? tokenA : tokenB;
    const winnerOwner = claims[0].rowCount ? "worker-a" : "worker-b";
    await pool.query(
      `UPDATE source_process_jobs
       SET status = 'PROCESSING', locked_by = $2, lease_token = $3,
           locked_until = now() + interval '60 seconds', attempts = 1
       WHERE id = $1`,
      [jobId, winnerOwner, winnerToken]
    );

    const renewed = await pool.query(
      `UPDATE source_process_leases SET locked_until = now() + interval '60 seconds', heartbeat_at = now()
       WHERE source_id = $1 AND process_type = $2 AND lease_token = $3 AND locked_until > now()
       RETURNING job_id`,
      [sourceId, processType, winnerToken]
    );
    assert.equal(renewed.rowCount, 1);

    await pool.query(
      "UPDATE source_process_leases SET locked_until = now() - interval '1 second' WHERE source_id = $1 AND process_type = $2",
      [sourceId, processType]
    );
    const staleRenewal = await pool.query(
      `UPDATE source_process_leases SET locked_until = now() + interval '60 seconds'
       WHERE source_id = $1 AND process_type = $2 AND lease_token = $3 AND locked_until > now()
       RETURNING job_id`,
      [sourceId, processType, winnerToken]
    );
    assert.equal(staleRenewal.rowCount, 0);

    const recoveryToken = randomUUID();
    const recovered = await acquire(clientB, recoveryToken, "worker-recovery");
    assert.equal(recovered.rowCount, 1);
    await pool.query(
      `UPDATE source_process_jobs SET locked_by = 'worker-recovery', lease_token = $2,
         locked_until = now() + interval '60 seconds' WHERE id = $1`,
      [jobId, recoveryToken]
    );
    const staleCompletion = await pool.query(
      `UPDATE source_process_jobs SET status = 'SUCCEEDED'
       WHERE id = $1 AND lease_token = $2
         AND EXISTS (SELECT 1 FROM source_process_leases WHERE job_id = $1 AND lease_token = $2 AND locked_until > now())
       RETURNING id`,
      [jobId, winnerToken]
    );
    assert.equal(staleCompletion.rowCount, 0);
    const currentLease = await pool.query(
      "SELECT locked_by, lease_token, job_id FROM source_process_leases WHERE source_id = $1 AND process_type = $2",
      [sourceId, processType]
    );
    assert.equal(currentLease.rows[0].locked_by, "worker-recovery");
    assert.equal(currentLease.rows[0].lease_token, recoveryToken);
    assert.equal(currentLease.rows[0].job_id, jobId);
    assert.ok(winnerOwner === "worker-a" || winnerOwner === "worker-b");
  } finally {
    clientA.release();
    clientB.release();
    await pool.query("DELETE FROM source_process_leases WHERE source_id = $1 AND process_type = $2", [sourceId, processType]);
    await pool.query("DELETE FROM source_process_jobs WHERE id = $1", [jobId]);
  }
});

test("PostgreSQL integration: abandoned processing jobs can be reclaimed after lease expiry", integration, async () => {
  const sourceId = "osm";
  const key = `ci-abandoned-${randomUUID()}`;
  const tokenA = randomUUID();
  const tokenB = randomUUID();
  const job = await pool.query(
    `INSERT INTO source_process_jobs
      (source_id, process_type, idempotency_key, status, attempts, locked_by, lease_token, locked_until)
     VALUES ($1, 'CAPTURE', $2, 'PROCESSING', 1, 'worker-abandoned', $3, now() - interval '1 second')
     RETURNING id`,
    [sourceId, key, tokenA]
  );
  const jobId = job.rows[0].id;
  try {
    const claimed = await pool.query(
      `UPDATE source_process_jobs
       SET locked_by = 'worker-recovery', lease_token = $2,
           locked_until = now() + interval '60 seconds', attempts = attempts + 1
       WHERE id = $1 AND status = 'PROCESSING' AND locked_until < now()
       RETURNING id, attempts, lease_token`,
      [jobId, tokenB]
    );
    assert.equal(claimed.rowCount, 1);
    assert.equal(claimed.rows[0].attempts, 2);
    assert.equal(claimed.rows[0].lease_token, tokenB);
  } finally {
    await pool.query("DELETE FROM source_process_jobs WHERE id = $1", [jobId]);
  }
});

test("PostGIS integration: combined spatial, temporal, category and status filters return only matching events", integration, async () => {
  const sourceId = "osm";
  const token = randomUUID();
  const insideRaw = await rawCapture(sourceId, `inside-${token}`);
  const outsideRaw = await rawCapture(sourceId, `outside-${token}`);
  const oldRaw = await rawCapture(sourceId, `old-${token}`);
  const inside = await pool.query(
    `INSERT INTO road_events
      (source_id, raw_record_id, external_id, category, status, geometry, country_code, observed_at, parser_version)
     VALUES
      ($1, $2, $3, 'ACCIDENT', 'ACTIVE', ST_SetSRID(ST_MakePoint(-3.7, 40.4),4326), 'ES', now() - interval '1 hour', 'ci-v1'),
      ($1, $4, $5, 'ACCIDENT', 'ACTIVE', ST_SetSRID(ST_MakePoint(12.5, 41.9),4326), 'IT', now() - interval '1 hour', 'ci-v1'),
      ($1, $6, $7, 'ROADWORK', 'CLEARED', ST_SetSRID(ST_MakePoint(-3.7, 40.4),4326), 'ES', now() - interval '30 days', 'ci-v1')
     RETURNING id`,
    [sourceId, insideRaw, `in-${token}`, outsideRaw, `out-${token}`, oldRaw, `old-${token}`]
  );
  try {
    const result = await pool.query(
      `SELECT id FROM road_events e
       WHERE e.geometry && ST_MakeEnvelope(-5, 39, 0, 42, 4326)
         AND ST_Intersects(e.geometry, ST_MakeEnvelope(-5, 39, 0, 42, 4326))
         AND e.country_code = 'ES'
         AND e.category = 'ACCIDENT'
         AND e.status = 'ACTIVE'
         AND COALESCE(e.observed_at, e.published_at, e.occurred_at) >= now() - interval '2 days'
       AND e.external_id = $1`,
      [`in-${token}`]
    );
    assert.equal(result.rowCount, 1);
    const combined = await pool.query(
      `SELECT count(*)::int AS count FROM road_events e
       WHERE e.geometry && ST_MakeEnvelope(-5, 39, 0, 42, 4326)
         AND ST_Intersects(e.geometry, ST_MakeEnvelope(-5, 39, 0, 42, 4326))
         AND e.country_code = 'ES' AND e.category = 'ACCIDENT' AND e.status = 'ACTIVE'
         AND COALESCE(e.observed_at, e.published_at, e.occurred_at) >= now() - interval '2 days'
       AND e.external_id = ANY($1::text[])`,
      [[`in-${token}`, `out-${token}`, `old-${token}`]]
    );
    assert.equal(combined.rows[0].count, 1);
  } finally {
    await pool.query("DELETE FROM road_events WHERE id = ANY($1::uuid[])", [inside.rows.map((row) => row.id)]);
  }
});

test("PostgreSQL integration: database errors are surfaced rather than treated as empty results", integration, async () => {
  await assert.rejects(
    () => pool.query("SELECT * FROM table_that_does_not_exist_for_ci"),
    (error) => error?.code === "42P01"
  );
});
