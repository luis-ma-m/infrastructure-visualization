import { randomUUID } from "node:crypto";
import pg from "pg";
import { refreshAlertStates } from "./alert-state.mjs";
import { drainQueue } from "./drain-queue.mjs";

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
const apiBaseUrlValue = process.env.API_BASE_URL;
const allowedApiHosts = new Set((process.env.API_ALLOWED_HOSTS || "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
const ingestionToken = process.env.INGESTION_API_TOKEN;
const workerId = process.env.WORKER_ID || `roadintel-${process.pid}-${randomUUID().slice(0, 8)}`;
const pollIntervalMs = Number(process.env.WORKER_POLL_INTERVAL_MS || 15000);
const concurrency = Math.min(8, Math.max(1, Number(process.env.WORKER_CONCURRENCY || 1)));
const leaseSeconds = 900;
const maxBatchesPerCycle = Number(process.env.WORKER_MAX_BATCHES_PER_CYCLE || 2);
if (!Number.isInteger(maxBatchesPerCycle) || maxBatchesPerCycle < 1 || maxBatchesPerCycle > 20) {
  throw new Error("WORKER_MAX_BATCHES_PER_CYCLE must be an integer between 1 and 20");
}

if (!databaseUrl) throw new Error("DATABASE_URL is required by the worker");
if (!apiBaseUrlValue) throw new Error("API_BASE_URL is required by the worker");
const apiUrl = new URL(apiBaseUrlValue);
if (
  apiUrl.protocol !== "https:" || apiUrl.username || apiUrl.password ||
  apiUrl.pathname !== "/" || apiUrl.search || apiUrl.hash ||
  !allowedApiHosts.has(apiUrl.hostname.toLowerCase())
) {
  throw new Error("API_BASE_URL must be an HTTPS origin whose hostname is listed in API_ALLOWED_HOSTS");
}
const apiBaseUrl = apiUrl.origin;
if (!ingestionToken) throw new Error("INGESTION_API_TOKEN is required by the worker");
if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 1000) throw new Error("WORKER_POLL_INTERVAL_MS must be at least 1000");
if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("WORKER_CONCURRENCY must be a positive integer");

const pool = new Pool({
  connectionString: databaseUrl,
  max: concurrency + 2,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  ...(process.env.DATABASE_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {})
});

let stopping = false;

function log(level, message, fields = {}) {
  process.stdout.write(JSON.stringify({ timestamp: new Date().toISOString(), level, message, workerId, ...fields }) + "\n");
}

async function enqueueDueCaptures() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const due = await client.query(`
      SELECT schedule.source_id, schedule.interval_seconds, schedule.max_attempts, schedule.next_run_at
      FROM source_process_schedules schedule
      JOIN data_sources source ON source.id = schedule.source_id
      WHERE schedule.process_type = 'CAPTURE'
        AND schedule.enabled = true
        AND source.enabled = true
        AND schedule.next_run_at <= now()
      ORDER BY schedule.next_run_at
      LIMIT 50
      FOR UPDATE OF schedule SKIP LOCKED
    `);
    for (const row of due.rows) {
      const scheduledFor = new Date(row.next_run_at);
      const key = `${row.source_id}:CAPTURE:${scheduledFor.toISOString()}`;
      await client.query(`
        INSERT INTO source_process_jobs
          (source_id, process_type, idempotency_key, scheduled_for, available_at, max_attempts)
        VALUES ($1, 'CAPTURE', $2, $3, now(), $4)
        ON CONFLICT (idempotency_key) DO NOTHING
      `, [row.source_id, key, scheduledFor, row.max_attempts]);
      await client.query(`
        UPDATE source_process_schedules
        SET next_run_at = now() + make_interval(secs => interval_seconds), updated_at = now()
        WHERE source_id = $1 AND process_type = 'CAPTURE'
      `, [row.source_id]);
    }
    await client.query("COMMIT");
    if (due.rowCount) log("info", "Scheduled due source captures", { count: due.rowCount });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function claimJob() {
  const client = await pool.connect();
  const owner = workerId;
  try {
    await client.query("BEGIN");
    const candidates = await client.query(`
      SELECT job.*
      FROM source_process_jobs job
      WHERE job.attempts < job.max_attempts
        AND (
          (job.status = 'PENDING' AND job.available_at <= now())
          OR (job.status = 'PROCESSING' AND job.locked_until < now())
        )
      ORDER BY job.available_at, job.scheduled_for, job.created_at
      LIMIT 10
      FOR UPDATE OF job SKIP LOCKED
    `);
    for (const job of candidates.rows) {
      const leaseToken = randomUUID();
      const lease = await client.query(`
        INSERT INTO source_process_leases
          (source_id, process_type, locked_by, lease_token, locked_until, heartbeat_at, job_id)
        VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5), now(), $6)
        ON CONFLICT (source_id, process_type) DO UPDATE
        SET locked_by = EXCLUDED.locked_by,
            lease_token = EXCLUDED.lease_token,
            locked_until = EXCLUDED.locked_until,
            heartbeat_at = now(),
            job_id = EXCLUDED.job_id
        WHERE source_process_leases.locked_until < now()
        RETURNING job_id, lease_token
      `, [job.source_id, job.process_type, owner, leaseToken, leaseSeconds, job.id]);
      if (!lease.rowCount) continue;
      const updated = await client.query(`
        UPDATE source_process_jobs
        SET status = 'PROCESSING', attempts = attempts + 1,
            locked_by = $2, lease_token = $3,
            locked_until = now() + make_interval(secs => $4),
            started_at = COALESCE(started_at, now()), updated_at = now()
        WHERE id = $1
          AND attempts < max_attempts
          AND (
            status = 'PENDING'
            OR (status = 'PROCESSING' AND locked_until < now())
          )
        RETURNING *
      `, [job.id, owner, leaseToken, leaseSeconds]);
      if (updated.rowCount !== 1) {
        await client.query(`
          DELETE FROM source_process_leases
          WHERE source_id = $1 AND process_type = $2 AND locked_by = $3
            AND lease_token = $4 AND job_id = $5
        `, [job.source_id, job.process_type, owner, leaseToken, job.id]);
        continue;
      }
      await client.query("COMMIT");
      return updated.rows[0];
    }
    await client.query(`
      UPDATE source_process_jobs
      SET status = 'DEAD', finished_at = now(), last_error = COALESCE(last_error, 'Maximum attempts exhausted'),
          locked_by = NULL, lease_token = NULL, locked_until = NULL, updated_at = now()
      WHERE attempts >= max_attempts
        AND status IN ('PENDING','PROCESSING')
        AND (locked_until IS NULL OR locked_until < now())
    `);
    await client.query("COMMIT");
    return null;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function heartbeat(job) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const lease = await client.query(`
      UPDATE source_process_leases
      SET locked_until = now() + make_interval(secs => $5), heartbeat_at = now()
      WHERE source_id = $1 AND process_type = $2 AND locked_by = $3
        AND lease_token = $4 AND job_id = $6 AND locked_until > now()
      RETURNING job_id
    `, [job.source_id, job.process_type, workerId, job.lease_token, leaseSeconds, job.id]);
    if (lease.rowCount !== 1) throw new Error("LEASE_LOST");
    const updated = await client.query(`
      UPDATE source_process_jobs
      SET locked_until = now() + make_interval(secs => $4), updated_at = now()
      WHERE id = $1 AND locked_by = $2 AND lease_token = $3 AND locked_until > now()
      RETURNING id
    `, [job.id, workerId, job.lease_token, leaseSeconds]);
    if (updated.rowCount !== 1) throw new Error("LEASE_LOST");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function callIngestionApi(path, timeoutMs, idempotencyKey, leaseSignal) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${ingestionToken}`,
      accept: "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {})
    },
    redirect: "error",
    signal: leaseSignal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), leaseSignal]) : AbortSignal.timeout(timeoutMs)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof body.error === "string" ? body.error : `Ingestion API returned HTTP ${response.status}`;
    throw new Error(message);
  }
  return body;
}

async function executeCapture(job, leaseSignal) {
  const schedule = await pool.query(`
    SELECT request_timeout_ms FROM source_process_schedules
    WHERE source_id = $1 AND process_type = 'CAPTURE'
  `, [job.source_id]);
  const timeoutMs = schedule.rows[0]?.request_timeout_ms ?? 60000;
  const result = await callIngestionApi(`/api/v1/ingestion/sources/${encodeURIComponent(job.source_id)}/run`, timeoutMs, job.idempotency_key, leaseSignal);
  const capture = result.data ?? {};
  if (typeof capture.rawRecordId !== "string" || typeof capture.contentHash !== "string") {
    throw new Error("Ingestion endpoint did not return a persisted raw capture reference and SHA-256 hash");
  }

  if (["dgt-ettraffic", "dgt-cameras", "dgt-srti"].includes(job.source_id) && result.processing === "PENDING_NORMALIZATION") {
    const rawRecordId = capture.rawRecordId;
    await pool.query(`
      INSERT INTO source_process_jobs
        (source_id, process_type, raw_record_id, idempotency_key, max_attempts)
      VALUES ($1, 'NORMALIZE', $2, $3, $4)
      ON CONFLICT (idempotency_key) DO NOTHING
    `, [job.source_id, rawRecordId, `${job.source_id}:NORMALIZE:${rawRecordId}`, job.max_attempts]);
  }

  return {
    rawRecordId: capture.rawRecordId,
    contentHash: capture.contentHash,
    bytesReceived: Number(capture.payloadBytes || 0),
    metadata: { ingestionRunId: capture.runId, fetchedAt: capture.fetchedAt, processing: result.processing }
  };
}

async function executeNormalization(job, leaseSignal) {
  if (!job.raw_record_id) throw new Error("Normalization job has no raw_record_id");
  const result = await callIngestionApi(
    `/api/v1/normalization/raw-records/${encodeURIComponent(job.raw_record_id)}/run`,
    Number(process.env.WORKER_NORMALIZATION_TIMEOUT_MS || 120000),
    job.idempotency_key,
    leaseSignal
  );
  return {
    rawRecordId: job.raw_record_id,
    recordsReceived: Number(result.sourceItems || 0),
    recordsAccepted: Number(result.accepted || 0),
    recordsRejected: Number(result.rejected || 0),
    duplicates: Number(result.duplicates || 0),
    metadata: result
  };
}

async function completeJob(job, result, durationMs) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(`
      UPDATE source_process_jobs job
      SET status = 'SUCCEEDED', finished_at = now(), duration_ms = $2,
          bytes_received = $3, content_hash = $4,
          records_received = $5, records_accepted = $6, records_rejected = $7,
          duplicates = $8, metadata = metadata || $9::jsonb,
          locked_by = NULL, lease_token = NULL, locked_until = NULL,
          last_error = NULL, updated_at = now()
      WHERE job.id = $1 AND job.locked_by = $10
        AND job.lease_token = $11 AND job.locked_until > now()
        AND EXISTS (
          SELECT 1 FROM source_process_leases lease
          WHERE lease.source_id = job.source_id
            AND lease.process_type = job.process_type
            AND lease.locked_by = $10
            AND lease.lease_token = $11
            AND lease.job_id = job.id
            AND lease.locked_until > now()
        )
      RETURNING job.id
    `, [
      job.id, durationMs, result.bytesReceived ?? 0, result.contentHash ?? null,
      result.recordsReceived ?? 0, result.recordsAccepted ?? 0, result.recordsRejected ?? 0,
      result.duplicates ?? 0, JSON.stringify(result.metadata ?? {}), workerId, job.lease_token
    ]);
    if (updated.rowCount !== 1) throw new Error("LEASE_LOST");
    await client.query(`
      DELETE FROM source_process_leases
      WHERE source_id = $1 AND process_type = $2 AND locked_by = $3
        AND lease_token = $4 AND job_id = $5
    `, [job.source_id, job.process_type, workerId, job.lease_token, job.id]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function failJob(job, error, durationMs) {
  const message = error instanceof Error ? error.message.slice(0, 2000) : "Unknown worker error";
  const exponent = Math.min(Math.max(job.attempts - 1, 0), 10);
  const baseMs = Math.min(15 * 60_000, 1000 * (2 ** exponent));
  const delayMs = Math.round(baseMs * (0.75 + Math.random() * 0.5));
  const terminal = job.attempts >= job.max_attempts;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const updated = await client.query(`
      UPDATE source_process_jobs job
      SET status = $2,
          available_at = CASE WHEN $2 = 'PENDING' THEN now() + make_interval(secs => $3 / 1000.0) ELSE available_at END,
          finished_at = CASE WHEN $2 = 'DEAD' THEN now() ELSE NULL END,
          duration_ms = $4, error_count = error_count + 1, last_error = $5,
          locked_by = NULL, lease_token = NULL, locked_until = NULL, updated_at = now()
      WHERE job.id = $1 AND job.locked_by = $6
        AND job.lease_token = $7 AND job.locked_until > now()
        AND EXISTS (
          SELECT 1 FROM source_process_leases lease
          WHERE lease.source_id = job.source_id
            AND lease.process_type = job.process_type
            AND lease.locked_by = $6
            AND lease.lease_token = $7
            AND lease.job_id = job.id
            AND lease.locked_until > now()
        )
      RETURNING job.id
    `, [job.id, terminal ? "DEAD" : "PENDING", delayMs, durationMs, message, workerId, job.lease_token]);
    if (updated.rowCount === 1) {
      if (terminal && job.process_type === "NORMALIZE" && job.raw_record_id) {
        const raw = await client.query(
          `UPDATE raw_records
           SET processing_status = 'FAILED', processing_error = $2
           WHERE id = $1 AND processing_status = 'PENDING'
           RETURNING ingestion_run_id`,
          [job.raw_record_id, message]
        );
        const runId = raw.rows[0]?.ingestion_run_id;
        if (runId) {
          await client.query(
            `UPDATE ingestion_runs
             SET status = 'FAILED', finished_at = COALESCE(finished_at, now()),
                 error_message = 'Normalization exhausted its retry policy'
             WHERE id = $1 AND status = 'RUNNING'`,
            [runId]
          );
        }
        await client.query(
          `UPDATE data_sources
           SET integration_status = 'DEGRADED', last_error_at = now(),
               last_error_message = $2, updated_at = now()
           WHERE id = $1`,
          [job.source_id, message]
        );
      }
      await client.query(`
        DELETE FROM source_process_leases
        WHERE source_id = $1 AND process_type = $2 AND locked_by = $3
          AND lease_token = $4 AND job_id = $5
      `, [job.source_id, job.process_type, workerId, job.lease_token, job.id]);
    }
    await client.query("COMMIT");
    if (updated.rowCount !== 1) {
      log("warn", "Ignored failure from worker without current lease", { jobId: job.id, sourceId: job.source_id });
      return;
    }
  } catch (failure) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw failure;
  } finally {
    client.release();
  }
  log(terminal ? "error" : "warn", "Process job failed", {
    jobId: job.id, sourceId: job.source_id, processType: job.process_type,
    attempt: job.attempts, maxAttempts: job.max_attempts, retryInMs: terminal ? null : delayMs, error: message
  });
}

async function runJob(job) {
  const started = Date.now();
  const controller = new AbortController();
  let leaseLost = false;
  const heartbeatTimer = setInterval(() => {
    void heartbeat(job).catch((error) => {
      leaseLost = true;
      controller.abort(error);
      log("error", "Lease lost; aborting worker action", { jobId: job.id, error: String(error) });
    });
  }, 20000);
  try {
    const result = job.process_type === "CAPTURE"
      ? await executeCapture(job, controller.signal)
      : await executeNormalization(job, controller.signal);
    if (leaseLost) throw new Error("LEASE_LOST");
    await completeJob(job, result, Date.now() - started);
    log("info", "Process job completed", {
      jobId: job.id, sourceId: job.source_id, processType: job.process_type,
      durationMs: Date.now() - started, rawRecordId: result.rawRecordId ?? null
    });
  } catch (error) {
    if (!leaseLost) await failJob(job, error, Date.now() - started);
  } finally {
    clearInterval(heartbeatTimer);
  }
}



async function tick() {
  await enqueueDueCaptures();
  try {
    await refreshAlertStates(pool);
  } catch (error) {
    log("error", "Alert state refresh failed; continuing ingestion", { error: error instanceof Error ? error.message : String(error) });
  }

  // A capture can enqueue its normalization job. Drain a small bounded number
  // of batches so dependent work is not stranded until the next cron trigger.
  const result = await drainQueue({
    maxBatches: maxBatchesPerCycle,
    claimBatch: () => Promise.all(Array.from({ length: concurrency }, () => claimJob())),
    processBatch: (jobs) => Promise.all(jobs.map(runJob))
  });
  if (result.jobsProcessed > 0) {
    log("info", "Worker cycle drained ingestion queue", result);
  }
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log("info", "Worker stopping after current work", { signal });
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

const runOnce = process.argv.includes("--once") || process.env.WORKER_RUN_ONCE === "true";

log("info", "Worker started", { pollIntervalMs, concurrency, runOnce });
if (runOnce) {
  try {
    await tick();
  } finally {
    await pool.end();
    log("info", "Worker stopped cleanly", { runOnce: true });
  }
} else {
  while (!stopping) {
    try {
      await tick();
    } catch (error) {
      log("error", "Worker polling cycle failed", { error: error instanceof Error ? error.message : String(error) });
    }
    if (!stopping) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  await pool.end();
  log("info", "Worker stopped cleanly", { runOnce: false });
}
