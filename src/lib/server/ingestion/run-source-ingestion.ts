import { createHash } from "node:crypto";
import { getPool } from "@/lib/server/db";
import type { DataSourceConnector } from "@/lib/server/connectors/types";

export interface IngestionResult {
  runId: string;
  rawRecordId: string;
  sourceId: string;
  fetchedAt: string;
  sourceUpdatedAt: string | null;
  contentHash: string;
  contentType: string;
  payloadBytes: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 2000) : "Unknown ingestion error";
}

export async function runSourceIngestion(connector: DataSourceConnector): Promise<IngestionResult> {
  const pool = getPool();
  let runId: string | null = null;

  // Reserve the run and release the database connection before network I/O.
  const setupClient = await pool.connect();
  try {
    const source = await setupClient.query(
      "SELECT id, enabled FROM data_sources WHERE id = $1",
      [connector.sourceId]
    );
    if (!source.rowCount) throw new Error(`Source not found: ${connector.sourceId}`);
    if (!source.rows[0].enabled) throw new Error(`Source is disabled: ${connector.sourceId}`);

    const run = await setupClient.query(
      "INSERT INTO ingestion_runs (source_id, status) VALUES ($1, 'RUNNING') RETURNING id",
      [connector.sourceId]
    );
    runId = String(run.rows[0].id);
  } finally {
    setupClient.release();
  }

  try {
    const capture = await connector.fetchLatest();
    if (!Buffer.isBuffer(capture.payload) || capture.payload.length === 0) {
      throw new Error("Connector returned an empty or invalid raw payload");
    }
    if (!capture.contentType.trim()) throw new Error("Connector returned no content type");
    if (Number.isNaN(capture.fetchedAt.getTime())) throw new Error("Connector returned an invalid fetch timestamp");

    const contentHash = createHash("sha256").update(capture.payload).digest("hex");
    const textProjection = capture.payload.toString("utf8");
    const persistClient = await pool.connect();

    try {
      await persistClient.query("BEGIN");
      const raw = await persistClient.query(
        `INSERT INTO raw_records (
          source_id, ingestion_run_id, fetched_at, source_updated_at,
          content_hash, content_type, payload_bytes, payload_text, processing_status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')
        RETURNING id`,
        [
          connector.sourceId,
          runId,
          capture.fetchedAt,
          capture.sourceUpdatedAt,
          contentHash,
          capture.contentType,
          capture.payload,
          textProjection
        ]
      );
      const rawRecordId = String(raw.rows[0].id);

      await persistClient.query(
        `UPDATE ingestion_runs SET
          finished_at = now(), status = 'SUCCEEDED',
          records_fetched = 1, records_inserted = 1,
          metadata = $2::jsonb
         WHERE id = $1`,
        [runId, JSON.stringify(capture.metadata)]
      );
      await persistClient.query(
        `UPDATE data_sources SET
          integration_status = 'ACTIVE', last_success_at = now(),
          last_error_at = NULL, last_error_message = NULL, updated_at = now()
         WHERE id = $1`,
        [connector.sourceId]
      );
      await persistClient.query("COMMIT");

      return {
        runId,
        rawRecordId,
        sourceId: connector.sourceId,
        fetchedAt: capture.fetchedAt.toISOString(),
        sourceUpdatedAt: capture.sourceUpdatedAt?.toISOString() ?? null,
        contentHash,
        contentType: capture.contentType,
        payloadBytes: capture.payload.length
      };
    } catch (error) {
      await persistClient.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      persistClient.release();
    }
  } catch (error) {
    const message = errorMessage(error);
    await pool.query(
      `UPDATE ingestion_runs SET finished_at = now(), status = 'FAILED', error_message = $2
       WHERE id = $1`,
      [runId, message]
    ).catch(() => undefined);
    await pool.query(
      `UPDATE data_sources SET integration_status = 'DEGRADED',
        last_error_at = now(), last_error_message = $2, updated_at = now()
       WHERE id = $1`,
      [connector.sourceId, message]
    ).catch(() => undefined);
    throw error;
  }
}
