import { getPool } from "../../../../../lib/server/db.ts";
import { deriveSourceStatus, sourceStaleAfterSeconds } from "../../../../../lib/server/observability-state.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sourceId = params.get("sourceId");
  const requestedStatus = params.get("status")?.toUpperCase() ?? null;
  const allowedStatuses = new Set(["DISABLED", "HEALTHY", "DEGRADED", "FAILED", "STALE", "PROCESSING", "PENDING"]);
  if (requestedStatus && !allowedStatuses.has(requestedStatus)) {
    return Response.json({ error: "Unsupported source status filter." }, { status: 400 });
  }
  const limit = Number(params.get("limit") ?? 50);
  const offset = Number(params.get("offset") ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return Response.json({ error: "limit must be an integer between 1 and 100." }, { status: 400 });
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
    return Response.json({ error: "offset must be an integer between 0 and 10000." }, { status: 400 });
  }

  try {
    const result = await getPool().query(`
      SELECT
        s.id, s.name, s.provider, s.country_codes AS "countryCodes",
        s.coverage_description AS coverage, s.data_categories AS categories,
        s.enabled, s.integration_status AS "integrationStatus",
        COALESCE(schedule.interval_seconds, s.polling_interval_seconds) AS "frequencySeconds",
        schedule.enabled AS "scheduleEnabled",
        schedule.next_run_at AS "nextRunAt",
        (SELECT MAX(r.started_at) FROM ingestion_runs r WHERE r.source_id = s.id) AS "lastIngestionAttemptAt",
        (SELECT MAX(j.started_at) FROM source_process_jobs j WHERE j.source_id = s.id) AS "lastJobAttemptAt",
        (SELECT MAX(raw.fetched_at) FROM raw_records raw WHERE raw.source_id = s.id) AS "lastCaptureAt",
        (SELECT MAX(raw.fetched_at) FROM raw_records raw WHERE raw.source_id = s.id AND raw.processing_status = 'PROCESSED') AS "lastProcessedCaptureAt",
        (SELECT MAX(r.finished_at) FROM ingestion_runs r WHERE r.source_id = s.id AND r.status IN ('FAILED','PARTIAL')) AS "lastIngestionErrorAt",
        (SELECT MAX(j.updated_at) FROM source_process_jobs j WHERE j.source_id = s.id AND j.status IN ('FAILED','DEAD')) AS "lastJobErrorAt",
        (SELECT COUNT(*)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.status = 'PENDING') AS "pendingJobs",
        (SELECT COUNT(*)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.status = 'PROCESSING') AS "processingJobs",
        (SELECT COUNT(*)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.status IN ('FAILED','DEAD')) AS "failedJobs",
        (SELECT COUNT(*)::int FROM ingestion_runs r WHERE r.source_id = s.id AND r.status = 'RUNNING') AS "runningIngestionRuns",
        (
          SELECT COUNT(*)::int FROM source_process_jobs j
          WHERE j.source_id = s.id AND j.status IN ('FAILED','DEAD')
            AND j.created_at > COALESCE(
              (SELECT MAX(success.created_at) FROM source_process_jobs success WHERE success.source_id = s.id AND success.status = 'SUCCEEDED'),
              '-infinity'::timestamptz
            )
        ) AS "consecutiveJobFailures",
        (
          SELECT COUNT(*)::int FROM ingestion_runs r
          WHERE r.source_id = s.id AND r.status = 'FAILED'
            AND r.started_at > COALESCE(
              (SELECT MAX(success.started_at) FROM ingestion_runs success WHERE success.source_id = s.id AND success.status IN ('SUCCEEDED','PARTIAL')),
              '-infinity'::timestamptz
            )
        ) AS "consecutiveIngestionFailures",
        (SELECT AVG(j.duration_ms)::float8 FROM source_process_jobs j WHERE j.source_id = s.id AND j.process_type = 'CAPTURE' AND j.status = 'SUCCEEDED' AND j.created_at > now() - interval '7 days') AS "averageCaptureDurationMs",
        (SELECT AVG(j.duration_ms)::float8 FROM source_process_jobs j WHERE j.source_id = s.id AND j.process_type = 'NORMALIZE' AND j.status = 'SUCCEEDED' AND j.created_at > now() - interval '7 days') AS "averageProcessingDurationMs",
        (SELECT COALESCE(SUM(j.bytes_received),0)::bigint FROM source_process_jobs j WHERE j.source_id = s.id AND j.process_type = 'CAPTURE' AND j.created_at > now() - interval '24 hours') AS "bytesReceived24h",
        (SELECT COALESCE(SUM(j.records_received),0)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.created_at > now() - interval '24 hours') AS "recordsReceived24h",
        (SELECT COALESCE(SUM(j.records_accepted),0)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.created_at > now() - interval '24 hours') AS "recordsAccepted24h",
        (SELECT COALESCE(SUM(j.records_rejected),0)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.created_at > now() - interval '24 hours') AS "recordsRejected24h",
        (SELECT COALESCE(SUM(j.duplicates),0)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.created_at > now() - interval '24 hours') AS "duplicates24h",
        (SELECT COALESCE(SUM(j.error_count),0)::int FROM source_process_jobs j WHERE j.source_id = s.id AND j.created_at > now() - interval '24 hours') AS "errors24h",
        COALESCE(
          (SELECT j.last_error FROM source_process_jobs j WHERE j.source_id = s.id AND j.last_error IS NOT NULL ORDER BY j.updated_at DESC LIMIT 1),
          (SELECT r.error_message FROM ingestion_runs r WHERE r.source_id = s.id AND r.error_message IS NOT NULL ORDER BY r.started_at DESC LIMIT 1),
          s.last_error_message
        ) AS "lastError"
      FROM data_sources s
      LEFT JOIN source_process_schedules schedule
        ON schedule.source_id = s.id AND schedule.process_type = 'CAPTURE'
      ORDER BY s.name, s.id
    `);

    const now = Date.now();
    const rows = result.rows.map((row) => {
      const consecutiveFailures = Math.max(Number(row.consecutiveJobFailures ?? 0), Number(row.consecutiveIngestionFailures ?? 0));
      const status = deriveSourceStatus({
        enabled: Boolean(row.enabled),
        processingJobs: Number(row.processingJobs ?? 0),
        runningIngestionRuns: Number(row.runningIngestionRuns ?? 0),
        consecutiveFailures,
        lastProcessedCaptureAt: row.lastProcessedCaptureAt,
        intervalSeconds: row.frequencySeconds == null ? null : Number(row.frequencySeconds),
        failedJobs: Number(row.failedJobs ?? 0),
        rejectedRecords24h: Number(row.recordsRejected24h ?? 0),
        scheduleEnabled: Boolean(row.scheduleEnabled),
        nextRunAt: row.nextRunAt
      }, now);
      const lastAttemptAt = [row.lastIngestionAttemptAt, row.lastJobAttemptAt]
        .filter(Boolean).map((value) => new Date(value).getTime()).sort((a,b) => b-a)[0] ?? null;
      const latestErrorAt = [row.lastIngestionErrorAt, row.lastJobErrorAt]
        .filter(Boolean).map((value) => new Date(value).getTime()).sort((a,b) => b-a)[0] ?? null;
      const lastProcessedAt = row.lastProcessedCaptureAt ? new Date(row.lastProcessedCaptureAt).getTime() : null;
      const frequencySeconds = row.frequencySeconds == null ? null : Number(row.frequencySeconds);
      const staleAfterSeconds = sourceStaleAfterSeconds(frequencySeconds);
      const rejected = Number(row.recordsRejected24h ?? 0);
      const received = Number(row.recordsReceived24h ?? 0);
      return {
        ...row,
        lastError: row.lastError ? "Latest attempt failed; detailed diagnostics are restricted." : null,
        lastSuccessfulCaptureAt: row.lastProcessedCaptureAt,
        status,
        consecutiveFailures,
        lastAttemptAt: lastAttemptAt == null ? null : new Date(lastAttemptAt).toISOString(),
        lastErrorAt: latestErrorAt == null ? null : new Date(latestErrorAt).toISOString(),
        ageSeconds: lastProcessedAt == null ? null : Math.max(0, Math.floor((now - lastProcessedAt) / 1000)),
        scheduleOverdue: Boolean(row.scheduleEnabled && row.nextRunAt && new Date(row.nextRunAt).getTime() < now),
        staleAfterSeconds,
        rejectionRate24h: received + rejected > 0 ? rejected / (received + rejected) : null
      };
    }).filter((row) => !sourceId || row.id === sourceId)
      .filter((row) => !requestedStatus || row.status === requestedStatus);

    return Response.json({
      data: rows.slice(offset, offset + limit),
      pagination: { limit, offset, total: rows.length, hasMore: offset + limit < rows.length },
      generatedAt: new Date(now).toISOString()
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    const dbError = error && typeof error === "object" ? error : {};
    console.error("GET /api/v1/observability/sources failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      code: "code" in dbError ? dbError.code : undefined,
      constraint: "constraint" in dbError ? dbError.constraint : undefined,
      table: "table" in dbError ? dbError.table : undefined,
      column: "column" in dbError ? dbError.column : undefined
    });
    return Response.json({ error: "Source observability is unavailable. Check database connectivity and migrations." }, { status: 503 });
  }
}
