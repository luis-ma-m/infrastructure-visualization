import { createHash, randomUUID } from "node:crypto";
import { getPool } from "../db.ts";
import type { DataSourceConnector } from "../connectors/types.ts";

export interface IngestionResult {
  runId: string;
  rawRecordId: string;
  sourceId: string;
  fetchedAt: string;
  sourceUpdatedAt: string | null;
  contentHash: string;
  contentType: string;
  payloadBytes: number;
  replayed?: boolean;
}

export class SourceDisabledError extends Error {
  constructor(sourceId: string) {
    super(`Source is disabled: ${sourceId}`);
    this.name = "SourceDisabledError";
  }
}

export class CaptureInProgressError extends Error {
  constructor() {
    super("A capture with this idempotency key is already in progress");
    this.name = "CaptureInProgressError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 2000) : "Unknown ingestion error";
}

export async function runSourceIngestion(connector: DataSourceConnector, idempotencyKey: string): Promise<IngestionResult> {
  if (
    typeof idempotencyKey !== "string" || idempotencyKey.length < 1 ||
    idempotencyKey.length > 200 || /[\u0000-\u001f\u007f]/.test(idempotencyKey)
  ) throw new Error("A valid Idempotency-Key header is required");

  const pool = getPool();
  const ownerToken = randomUUID();
  let runId: string | null = null;
  let replay: IngestionResult | null = null;
  const setupClient = await pool.connect();

  try {
    await setupClient.query("BEGIN");
    await setupClient.query(
      `INSERT INTO source_capture_requests
        (source_id, idempotency_key, status, owner_token, lease_expires_at)
       VALUES ($1, $2, 'RUNNING', $3, now() + interval '15 minutes')
       ON CONFLICT (source_id, idempotency_key) DO NOTHING`,
      [connector.sourceId, idempotencyKey, ownerToken]
    );
    const request = await setupClient.query(
      `SELECT status, owner_token, lease_expires_at, ingestion_run_id, response
       FROM source_capture_requests WHERE source_id = $1 AND idempotency_key = $2 FOR UPDATE`,
      [connector.sourceId, idempotencyKey]
    );
    if (!request.rowCount) throw new Error("Capture idempotency reservation could not be created");
    const existing = request.rows[0];

    if (existing.status === "SUCCEEDED" && existing.response) {
      replay = { ...(existing.response as IngestionResult), replayed: true };
      await setupClient.query("COMMIT");
    } else if (
      existing.status === "RUNNING" &&
      existing.owner_token !== ownerToken &&
      new Date(existing.lease_expires_at).getTime() > Date.now()
    ) {
      await setupClient.query("COMMIT");
      throw new CaptureInProgressError();
    } else {
      if (existing.status === "RUNNING" && existing.ingestion_run_id) {
        await setupClient.query(
          `UPDATE ingestion_runs SET status = 'FAILED', finished_at = now(),
             error_message = 'Capture request lease expired before completion'
           WHERE id = $1 AND status = 'RUNNING'`,
          [existing.ingestion_run_id]
        );
      }
      const source = await setupClient.query("SELECT enabled FROM data_sources WHERE id = $1", [connector.sourceId]);
      if (!source.rowCount) throw new Error(`Source not found: ${connector.sourceId}`);
      if (!source.rows[0].enabled) throw new SourceDisabledError(connector.sourceId);

      await setupClient.query(
        `UPDATE source_capture_requests
         SET status = 'RUNNING', owner_token = $3, lease_expires_at = now() + interval '15 minutes',
             ingestion_run_id = NULL, raw_record_id = NULL, response = NULL, last_error = NULL, updated_at = now()
         WHERE source_id = $1 AND idempotency_key = $2`,
        [connector.sourceId, idempotencyKey, ownerToken]
      );
      const run = await setupClient.query(
        "INSERT INTO ingestion_runs (source_id, status) VALUES ($1, 'RUNNING') RETURNING id",
        [connector.sourceId]
      );
      runId = String(run.rows[0].id);
      await setupClient.query(
        `UPDATE source_capture_requests SET ingestion_run_id = $3, updated_at = now()
         WHERE source_id = $1 AND idempotency_key = $2 AND owner_token = $4`,
        [connector.sourceId, idempotencyKey, runId, ownerToken]
      );
      await setupClient.query("COMMIT");
    }
  } catch (error) {
    await setupClient.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    setupClient.release();
  }
  if (replay) return replay;

  try {
    const capture = await connector.fetchLatest();
    if (!Buffer.isBuffer(capture.payload) || capture.payload.length === 0) throw new Error("Connector returned an empty or invalid raw payload");
    if (!capture.contentType.trim()) throw new Error("Connector returned no content type");
    if (Number.isNaN(capture.fetchedAt.getTime())) throw new Error("Connector returned an invalid fetch timestamp");

    const contentHash = createHash("sha256").update(capture.payload).digest("hex");
    const result: IngestionResult = {
      runId: runId!, rawRecordId: "", sourceId: connector.sourceId,
      fetchedAt: capture.fetchedAt.toISOString(),
      sourceUpdatedAt: capture.sourceUpdatedAt?.toISOString() ?? null,
      contentHash, contentType: capture.contentType, payloadBytes: capture.payload.length
    };
    const persistClient = await pool.connect();
    try {
      await persistClient.query("BEGIN");
      const raw = await persistClient.query(
        `INSERT INTO raw_records (
          source_id, ingestion_run_id, fetched_at, source_updated_at,
          content_hash, content_type, payload_bytes, payload_text, processing_status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING') RETURNING id`,
        [connector.sourceId, runId, capture.fetchedAt, capture.sourceUpdatedAt,
          contentHash, capture.contentType, capture.payload, capture.payload.toString("utf8")]
      );
      result.rawRecordId = String(raw.rows[0].id);
      await persistClient.query(
        `UPDATE ingestion_runs
         SET finished_at = CASE WHEN $3 THEN NULL ELSE now() END,
             status = CASE WHEN $3 THEN 'RUNNING' ELSE 'SUCCEEDED' END,
             records_fetched = 1, records_inserted = 1, metadata = $2::jsonb
         WHERE id = $1`,
        [
          runId,
          JSON.stringify({ ...capture.metadata, normalizationPending: ["dgt-ettraffic", "dgt-cameras", "dgt-srti"].includes(connector.sourceId) }),
          ["dgt-ettraffic", "dgt-cameras", "dgt-srti"].includes(connector.sourceId)
        ]
      );
      // A successful HTTP capture is not a successful integration. Sources that
      // require parsing/normalization remain PROCESSING until the worker commits
      // their canonical records. Only raw-only sources may become ACTIVE here.
      const normalizationRequired = ["dgt-ettraffic", "dgt-cameras", "dgt-srti"].includes(connector.sourceId);
      if (normalizationRequired) {
        await persistClient.query(
          `UPDATE data_sources SET integration_status = 'PROCESSING',
            last_success_at = now(), last_error_at = NULL, last_error_message = NULL, updated_at = now()
           WHERE id = $1`,
          [connector.sourceId]
        );
      } else {
        await persistClient.query(
          `UPDATE data_sources SET integration_status = 'ACTIVE', last_success_at = now(),
            last_error_at = NULL, last_error_message = NULL, updated_at = now() WHERE id = $1`,
          [connector.sourceId]
        );
      }
      const completed = await persistClient.query(
        `UPDATE source_capture_requests
         SET status = 'SUCCEEDED', raw_record_id = $3, response = $4::jsonb,
             lease_expires_at = now(), last_error = NULL, updated_at = now()
         WHERE source_id = $1 AND idempotency_key = $2 AND owner_token = $5
           AND status = 'RUNNING' AND lease_expires_at > now()
         RETURNING id`,
        [connector.sourceId, idempotencyKey, result.rawRecordId, JSON.stringify(result), ownerToken]
      );
      if (completed.rowCount !== 1) throw new Error("Capture request lease was lost before persistence completed");
      await persistClient.query("COMMIT");
      return result;
    } catch (error) {
      await persistClient.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      persistClient.release();
    }
  } catch (error) {
    const message = errorMessage(error);
    if (runId) {
      await pool.query(
        `UPDATE ingestion_runs SET finished_at = now(), status = 'FAILED', error_message = $2
         WHERE id = $1 AND status = 'RUNNING'`,
        [runId, message]
      ).catch(() => undefined);
    }
    await pool.query(
      `UPDATE data_sources SET integration_status = 'DEGRADED', last_error_at = now(),
        last_error_message = $2, updated_at = now() WHERE id = $1`,
      [connector.sourceId, message]
    ).catch(() => undefined);
    await pool.query(
      `UPDATE source_capture_requests SET status = 'FAILED', lease_expires_at = now(),
        last_error = $3, updated_at = now()
       WHERE source_id = $1 AND idempotency_key = $2 AND owner_token = $4 AND status = 'RUNNING'`,
      [connector.sourceId, idempotencyKey, message, ownerToken]
    ).catch(() => undefined);
    throw error;
  }
}
