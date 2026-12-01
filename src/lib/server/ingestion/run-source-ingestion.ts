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

export async function runSourceIngestion(connector: DataSourceConnector): Promise<IngestionResult> {
  const pool = getPool();
  const client = await pool.connect();
  let runId: string | null = null;

  try {
    const source = await client.query(
      "SELECT id, enabled FROM data_sources WHERE id = $1",
      [connector.sourceId]
    );
    if (!source.rowCount) throw new Error(`Source not found: ${connector.sourceId}`);
    if (!source.rows[0].enabled) throw new Error(`Source is disabled: ${connector.sourceId}`);

    const run = await client.query(
      "INSERT INTO ingestion_runs (source_id, status) VALUES ($1, 'RUNNING') RETURNING id",
      [connector.sourceId]
    );
    const currentRunId = String(run.rows[0].id);
    runId = currentRunId;

    const capture = await connector.fetchLatest();
    const contentHash = createHash("sha256").update(capture.payload).digest("hex");
    const textProjection = capture.payload.toString("utf8");

    await client.query("BEGIN");
    const raw = await client.query(
      `INSERT INTO raw_records (
        source_id, ingestion_run_id, fetched_at, source_updated_at,
        content_hash, content_type, payload_bytes, payload_text, processing_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING')
      RETURNING id`,
      [
        connector.sourceId,
        currentRunId,
        capture.fetchedAt,
        capture.sourceUpdatedAt,
        contentHash,
        capture.contentType,
        capture.payload,
        textProjection
      ]
    );
    const rawRecordId = raw.rows[0].id;

    await client.query(
      `UPDATE ingestion_runs SET
        finished_at = now(), status = 'SUCCEEDED',
        records_fetched = 1, records_inserted = 1,
        metadata = $2::jsonb
       WHERE id = $1`,
      [currentRunId, JSON.stringify(capture.metadata)]
    );
    await client.query(
      `UPDATE data_sources SET
        integration_status = 'ACTIVE', last_success_at = now(),
        last_error_at = NULL, last_error_message = NULL, updated_at = now()
       WHERE id = $1`,
      [connector.sourceId]
    );
    await client.query("COMMIT");

    return {
      runId: currentRunId,
      rawRecordId,
      sourceId: connector.sourceId,
      fetchedAt: capture.fetchedAt.toISOString(),
      sourceUpdatedAt: capture.sourceUpdatedAt?.toISOString() ?? null,
      contentHash,
      contentType: capture.contentType,
      payloadBytes: capture.payload.length
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const message = error instanceof Error ? error.message.slice(0, 2000) : "Unknown ingestion error";
    if (runId) {
      await client.query(
        `UPDATE ingestion_runs SET finished_at = now(), status = 'FAILED', error_message = $2
         WHERE id = $1`,
        [runId, message]
      ).catch(() => undefined);
    }
    if (runId) {
      await client.query(
        `UPDATE data_sources SET integration_status = 'DEGRADED',
          last_error_at = now(), last_error_message = $2, updated_at = now()
         WHERE id = $1`,
        [connector.sourceId, message]
      ).catch(() => undefined);
    }
    throw error;
  } finally {
    client.release();
  }
}
