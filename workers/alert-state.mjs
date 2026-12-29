export async function refreshAlertStates(database) {
  const sources = await database.query(`
    SELECT source.id, source.enabled,
      COALESCE(schedule.interval_seconds, source.polling_interval_seconds) AS interval_seconds,
      (SELECT COUNT(*)::int
       FROM source_process_jobs failed
       WHERE failed.source_id = source.id
         AND failed.status IN ('FAILED', 'DEAD')
         AND failed.created_at > COALESCE(
           (SELECT MAX(success.created_at)
            FROM source_process_jobs success
            WHERE success.source_id = source.id AND success.status = 'SUCCEEDED'),
           '-infinity'::timestamptz
         )) AS consecutive_failures,
      (SELECT MAX(raw.fetched_at)
       FROM raw_records raw
       WHERE raw.source_id = source.id AND raw.processing_status = 'PROCESSED') AS last_processed_at,
      (SELECT COUNT(*)::int
       FROM source_process_jobs stalled
       WHERE stalled.source_id = source.id
         AND stalled.status = 'PROCESSING'
         AND stalled.locked_until < now()) AS stalled_jobs,
      (SELECT COALESCE(SUM(job.records_accepted), 0)::int
       FROM source_process_jobs job
       WHERE job.source_id = source.id AND job.created_at > now() - interval '24 hours') AS records_accepted,
      (SELECT COALESCE(SUM(job.records_rejected), 0)::int
       FROM source_process_jobs job
       WHERE job.source_id = source.id AND job.created_at > now() - interval '24 hours') AS records_rejected
      , schedule.enabled AS schedule_enabled, schedule.next_run_at
    FROM data_sources source
    LEFT JOIN source_process_schedules schedule
      ON schedule.source_id = source.id AND schedule.process_type = 'CAPTURE'
  `);

  for (const source of sources.rows) {
    const activeAlerts = [];
    if (source.enabled && Number(source.consecutive_failures) >= 3) {
      activeAlerts.push({
        type: "REPEATED_FAILURES",
        fingerprint: "consecutive-failures",
        details: { consecutiveFailures: Number(source.consecutive_failures) }
      });
    }

    if (source.enabled && source.schedule_enabled && source.interval_seconds != null) {
      const staleAfterSeconds = Math.max(Number(source.interval_seconds) * 2, 600);
      if (source.last_processed_at) {
        const ageSeconds = (Date.now() - new Date(source.last_processed_at).getTime()) / 1000;
        if (Number.isFinite(ageSeconds) && ageSeconds > staleAfterSeconds) {
          activeAlerts.push({
            type: "STALE_SOURCE",
            fingerprint: "stale-processed-capture",
            details: { ageSeconds: Math.floor(ageSeconds), staleAfterSeconds }
          });
        }
      } else if (source.next_run_at) {
        const overdueSeconds = (Date.now() - new Date(source.next_run_at).getTime()) / 1000;
        if (Number.isFinite(overdueSeconds) && overdueSeconds > staleAfterSeconds) {
          activeAlerts.push({
            type: "STALE_SOURCE",
            fingerprint: "missing-first-capture",
            details: { overdueSeconds: Math.floor(overdueSeconds), staleAfterSeconds, missingFirstCapture: true }
          });
        }
      }
    }

    if (source.enabled && Number(source.stalled_jobs) > 0) {
      activeAlerts.push({
        type: "PROCESSING_STALLED",
        fingerprint: "expired-processing-lease",
        details: { stalledJobs: Number(source.stalled_jobs) }
      });
    }

    const accepted = Number(source.records_accepted || 0);
    const rejected = Number(source.records_rejected || 0);
    const total = accepted + rejected;
    if (source.enabled && total >= 20 && rejected / total >= 0.2) {
      activeAlerts.push({
        type: "HIGH_REJECTION_RATE",
        fingerprint: "rejection-rate-24h",
        details: { accepted, rejected, rejectionRate: rejected / total }
      });
    }

    for (const alert of activeAlerts) {
      await database.query(`
        INSERT INTO source_alert_states
          (source_id, alert_type, fingerprint, status, first_seen_at, last_seen_at, occurrences, details)
        VALUES ($1, $2, $3, 'ACTIVE', now(), now(), 1, $4::jsonb)
        ON CONFLICT (source_id, alert_type, fingerprint) DO UPDATE
        SET status = 'ACTIVE',
            occurrences = CASE
              WHEN source_alert_states.status = 'ACTIVE' THEN source_alert_states.occurrences + 1
              ELSE 1
            END,
            last_seen_at = now(),
            details = EXCLUDED.details,
            updated_at = now()
      `, [source.id, alert.type, alert.fingerprint, JSON.stringify(alert.details)]);
    }

    const activeTypes = activeAlerts.map((alert) => alert.type);
    await database.query(`
      UPDATE source_alert_states
      SET status = 'RESOLVED', updated_at = now()
      WHERE source_id = $1 AND status = 'ACTIVE'
        AND NOT (alert_type = ANY($2::text[]))
    `, [source.id, activeTypes]);
  }
}
