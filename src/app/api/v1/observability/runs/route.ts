import { getPool } from "../../../../../lib/server/db.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const values: unknown[] = [];
  const filters: string[] = [];
  const sourceId = params.get("sourceId");
  const processType = params.get("processType")?.toUpperCase();
  const status = params.get("status")?.toUpperCase();
  const fromValue = params.get("from");
  const toValue = params.get("to");
  const limit = Number(params.get("limit") ?? 50);
  const offset = Number(params.get("offset") ?? 0);

  if (processType && !["CAPTURE", "NORMALIZE"].includes(processType)) {
    return Response.json({ error: "processType must be CAPTURE or NORMALIZE." }, { status: 400 });
  }
  if (status && !["RUNNING", "PENDING", "PROCESSING", "SUCCEEDED", "PARTIAL", "FAILED", "DEAD"].includes(status)) {
    return Response.json({ error: "Unsupported execution status." }, { status: 400 });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return Response.json({ error: "limit must be an integer between 1 and 100." }, { status: 400 });
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
    return Response.json({ error: "offset must be an integer between 0 and 10000." }, { status: 400 });
  }

  let from: Date | null = null;
  let to: Date | null = null;
  if (fromValue) {
    from = new Date(fromValue);
    if (Number.isNaN(from.getTime())) return Response.json({ error: "Invalid from date." }, { status: 400 });
  }
  if (toValue) {
    to = new Date(toValue);
    if (Number.isNaN(to.getTime())) return Response.json({ error: "Invalid to date." }, { status: 400 });
  }
  if (from && to && from > to) return Response.json({ error: "'from' must be earlier than or equal to 'to'." }, { status: 400 });

  if (sourceId) {
    values.push(sourceId);
    filters.push(`runs.source_id = $${values.length}`);
  }
  if (processType) {
    values.push(processType);
    filters.push(`runs.process_type = $${values.length}`);
  }
  if (status) {
    values.push(status);
    filters.push(`runs.status = $${values.length}`);
  }
  if (from) {
    values.push(from.toISOString());
    filters.push(`runs.started_at >= $${values.length}`);
  }
  if (to) {
    values.push(to.toISOString());
    filters.push(`runs.started_at <= $${values.length}`);
  }

  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  try {
    const pool = getPool();
    const [rows, count] = await Promise.all([
      pool.query(`
        WITH runs AS (
          SELECT
            ingestion.id::text AS id,
            ingestion.source_id,
            source.name AS "sourceName",
            'CAPTURE'::text AS process_type,
            ingestion.started_at,
            ingestion.finished_at,
            ingestion.status,
            ingestion.records_fetched AS records_received,
            ingestion.records_inserted AS records_accepted,
            CASE WHEN jsonb_typeof(ingestion.metadata->'rejected') = 'array'
              THEN jsonb_array_length(ingestion.metadata->'rejected') ELSE 0 END AS records_rejected,
            0::int AS duplicates,
            0::int AS error_count,
            NULL::bigint AS bytes_received,
            NULL::text AS content_hash,
            NULL::uuid AS raw_record_id,
            COALESCE(ingestion.error_message, ingestion.metadata->>'error') AS last_error,
            ingestion.metadata,
            CASE WHEN ingestion.finished_at IS NOT NULL
              THEN GREATEST(0, EXTRACT(EPOCH FROM (ingestion.finished_at - ingestion.started_at)) * 1000)::int
              ELSE NULL END AS duration_ms,
            1::int AS attempts
          FROM ingestion_runs ingestion
          JOIN data_sources source ON source.id = ingestion.source_id
          WHERE NOT EXISTS (
            SELECT 1 FROM source_process_jobs job
            WHERE job.metadata->>'ingestionRunId' = ingestion.id::text
          )
          UNION ALL
          SELECT
            job.id::text AS id,
            job.source_id,
            source.name AS "sourceName",
            job.process_type,
            COALESCE(job.started_at, job.scheduled_for) AS started_at,
            job.finished_at,
            job.status,
            job.records_received,
            job.records_accepted,
            job.records_rejected,
            job.duplicates,
            job.error_count,
            job.bytes_received,
            job.content_hash,
            job.raw_record_id,
            job.last_error,
            job.metadata,
            job.duration_ms,
            job.attempts
          FROM source_process_jobs job
          JOIN data_sources source ON source.id = job.source_id
        )
        SELECT runs.id, runs.source_id AS "sourceId", runs."sourceName",
          runs.process_type AS "processType", runs.started_at AS "startedAt",
          runs.finished_at AS "finishedAt", runs.status, runs.duration_ms AS "durationMs",
          runs.bytes_received AS "bytesReceived", runs.content_hash AS "contentHash",
          runs.records_received AS "recordsReceived", runs.records_accepted AS "recordsAccepted",
          runs.records_rejected AS "recordsRejected", runs.duplicates, runs.error_count AS "errorCount",
          runs.raw_record_id AS "rawRecordId", runs.attempts,
          CASE WHEN runs.last_error IS NULL THEN NULL
            ELSE 'Execution failed; detailed diagnostics are restricted.' END AS "lastError"
        FROM runs ${where}
        ORDER BY runs.started_at DESC, runs.id DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}
      `, [...values, limit, offset]),
      pool.query(`
        WITH runs AS (
          SELECT ingestion.id::text AS id, ingestion.source_id, 'CAPTURE'::text AS process_type,
            ingestion.started_at, ingestion.status
          FROM ingestion_runs ingestion
          WHERE NOT EXISTS (
            SELECT 1 FROM source_process_jobs job
            WHERE job.metadata->>'ingestionRunId' = ingestion.id::text
          )
          UNION ALL
          SELECT job.id::text, job.source_id, job.process_type,
            COALESCE(job.started_at, job.scheduled_for), job.status
          FROM source_process_jobs job
        )
        SELECT COUNT(*)::int AS total FROM runs ${where}
      `, values)
    ]);
    const total = Number(count.rows[0]?.total ?? 0);
    return Response.json({
      data: rows.rows,
      pagination: { limit, offset, total, hasMore: offset + rows.rows.length < total }
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    const dbError = error && typeof error === "object" ? error : {};
    console.error("GET /api/v1/observability/runs failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      code: "code" in dbError ? dbError.code : undefined,
      constraint: "constraint" in dbError ? dbError.constraint : undefined,
      table: "table" in dbError ? dbError.table : undefined,
      column: "column" in dbError ? dbError.column : undefined
    });
    return Response.json({ error: "Execution history is unavailable. Check database connectivity and migrations." }, { status: 503 });
  }
}
