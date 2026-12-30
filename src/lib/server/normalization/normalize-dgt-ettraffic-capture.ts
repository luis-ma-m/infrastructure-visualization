import { getPool } from "../db.ts";
import { DgtEtrafficParserV1 } from "../parsers/dgt-ettraffic-v1.ts";

export interface EtrafficRawCaptureRow {
  id: string;
  source_id: string;
  ingestion_run_id: string | null;
  payload_bytes: Buffer;
  content_type: string;
  fetched_at: Date | string;
  source_updated_at: Date | string | null;
  content_hash: string;
  processing_status: "PENDING" | "PROCESSED" | "FAILED" | "IGNORED";
  parser_version: string | null;
}

export async function normalizeDgtEtrafficCapture(row: EtrafficRawCaptureRow) {
  if (row.source_id !== "dgt-ettraffic") throw new Error("Raw capture belongs to a different source");
  const parser = new DgtEtrafficParserV1();
  if (!parser.supports(row.content_type)) throw new Error("DGT eTraffic capture content type is not supported");

  let parsed;
  try {
    parsed = await parser.parse({
      rawRecordId: row.id,
      sourceId: row.source_id,
      payload: row.payload_bytes,
      contentType: row.content_type,
      fetchedAt: new Date(row.fetched_at),
      sourceUpdatedAt: row.source_updated_at ? new Date(row.source_updated_at) : null
    });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 1000) : "DGT eTraffic parser failed";
    await getPool().query(
      "UPDATE raw_records SET processing_status = 'FAILED', processing_error = $2, parser_version = $3 WHERE id = $1",
      [row.id, message, parser.parserVersion]
    );
    if (row.ingestion_run_id) {
      await getPool().query(
        "UPDATE ingestion_runs SET status = 'FAILED', finished_at = now(), error_message = $2 WHERE id = $1",
        [row.ingestion_run_id, "DGT eTraffic normalization failed"]
      );
    }
    await getPool().query(
      "UPDATE data_sources SET integration_status = 'DEGRADED', last_error_at = now(), last_error_message = $1, updated_at = now() WHERE id = 'dgt-ettraffic'",
      [message]
    );
    throw error;
  }

  const client = await getPool().connect();
  let insertedEvents = 0;
  let updatedEvents = 0;
  let historySnapshotsInserted = 0;
  try {
    await client.query("BEGIN");
    const current = await client.query(
      "SELECT source_id, processing_status, parser_version FROM raw_records WHERE id = $1 FOR UPDATE",
      [row.id]
    );
    if (!current.rowCount || current.rows[0].source_id !== "dgt-ettraffic") {
      throw new Error("DGT eTraffic raw capture does not exist or has a different source");
    }
    if (current.rows[0].processing_status === "PROCESSED" &&
        current.rows[0].parser_version === parser.parserVersion) {
      await client.query("COMMIT");
      return {
        rawRecordId: row.id, sourceId: "dgt-ettraffic", parserVersion: parser.parserVersion,
        sourceItems: parsed.sourceItemCount, accepted: parsed.records.length,
        rejected: parsed.rejected.length, warnings: parsed.warnings.length,
        replayed: true, eventsInserted: 0, eventsUpdated: 0, historySnapshotsInserted: 0,
        diagnostics: { rejected: parsed.rejected, warnings: parsed.warnings }
      };
    }

    const newer = await client.query(
      "SELECT MAX(fetched_at) AS latest FROM raw_records WHERE source_id = 'dgt-ettraffic' AND processing_status = 'PROCESSED' AND id <> $1",
      [row.id]
    );
    if (newer.rows[0]?.latest && new Date(newer.rows[0].latest).getTime() > new Date(row.fetched_at).getTime()) {
      await client.query(
        "UPDATE raw_records SET processing_status = 'IGNORED', processing_error = NULL, parser_version = $2 WHERE id = $1",
        [row.id, parser.parserVersion]
      );
      if (row.ingestion_run_id) {
        await client.query(
          "UPDATE ingestion_runs SET status = 'SUCCEEDED', finished_at = now(), metadata = metadata || $2::jsonb WHERE id = $1",
          [row.ingestion_run_id, JSON.stringify({ parserVersion: parser.parserVersion, skippedStaleCapture: true })]
        );
      }
      await client.query("COMMIT");
      return {
        rawRecordId: row.id, sourceId: "dgt-ettraffic", parserVersion: parser.parserVersion,
        sourceItems: parsed.sourceItemCount, accepted: parsed.records.length,
        rejected: parsed.rejected.length, warnings: parsed.warnings.length,
        skippedStaleCapture: true, eventsInserted: 0, eventsUpdated: 0,
        historySnapshotsInserted: 0, diagnostics: { rejected: parsed.rejected, warnings: parsed.warnings }
      };
    }

    for (const event of parsed.records) {
      const geometryJson = event.geometry ? JSON.stringify(event.geometry) : null;
      const canonicalSnapshot = {
        sourceId: "dgt-ettraffic",
        externalId: event.externalId,
        situationId: event.situationId,
        category: event.category,
        title: event.title,
        description: event.description,
        status: event.status,
        geometry: event.geometry,
        roadName: event.roadName,
        province: event.province,
        municipality: event.municipality,
        sourceStartTime: event.sourceStartTime,
        parserVersion: parser.parserVersion,
        rawRecordId: row.id,
        contentHash: row.content_hash,
        provenance: event.provenance
      };
      const saved = await client.query(
        `INSERT INTO road_events (
          source_id, raw_record_id, external_id, category, title, description, status,
          geometry, country_code, administrative_area, parser_version, provenance
        ) VALUES (
          'dgt-ettraffic', $1, $2, $3, $4, $5, $6,
          CASE WHEN $7::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($7), 4326) END,
          'ES', $8, $9, $10::jsonb
        )
        ON CONFLICT (source_id, external_id) WHERE external_id IS NOT NULL
        DO UPDATE SET
          raw_record_id = EXCLUDED.raw_record_id,
          category = EXCLUDED.category,
          title = EXCLUDED.title,
          description = EXCLUDED.description,
          status = EXCLUDED.status,
          geometry = EXCLUDED.geometry,
          administrative_area = EXCLUDED.administrative_area,
          parser_version = EXCLUDED.parser_version,
          provenance = EXCLUDED.provenance,
          updated_at = now()
        RETURNING id, (xmax = 0) AS inserted`,
        [
          row.id, event.externalId, event.category, event.title, event.description, event.status,
          geometryJson, [event.province, event.municipality].filter(Boolean).join(" · ") || null,
          parser.parserVersion,
          JSON.stringify({
            ...event.provenance,
            sourceId: "dgt-ettraffic",
            externalId: event.externalId,
            rawRecordId: row.id,
            rawContentHash: row.content_hash,
            parserVersion: parser.parserVersion,
            sourceStartTime: event.sourceStartTime,
            sourceTimeZone: "not supplied by source"
          })
        ]
      );
      const roadEventId = String(saved.rows[0].id);
      if (saved.rows[0].inserted) insertedEvents++;
      else updatedEvents++;

      const history = await client.query(
        `INSERT INTO road_event_history (road_event_id, raw_record_id, parser_version, normalized_snapshot)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (road_event_id, raw_record_id, parser_version) DO NOTHING
         RETURNING id`,
        [roadEventId, row.id, parser.parserVersion, JSON.stringify(canonicalSnapshot)]
      );
      if (history.rowCount) historySnapshotsInserted++;
    }

    await client.query(
      "UPDATE raw_records SET processing_status = 'PROCESSED', processing_error = NULL, parser_version = $2 WHERE id = $1",
      [row.id, parser.parserVersion]
    );
    if (row.ingestion_run_id) {
      await client.query(
        `UPDATE ingestion_runs SET status = $2, finished_at = now(),
          records_fetched = $3, records_inserted = $4, records_updated = $5,
          metadata = metadata || $6::jsonb WHERE id = $1`,
        [
          row.ingestion_run_id, parsed.rejected.length ? "PARTIAL" : "SUCCEEDED",
          parsed.sourceItemCount, insertedEvents, updatedEvents,
          JSON.stringify({
            parserVersion: parser.parserVersion, accepted: parsed.records.length,
            rejected: parsed.rejected, warnings: parsed.warnings,
            historySnapshotsInserted
          })
        ]
      );
    }
    const partial = parsed.rejected.length > 0;
    const sourceError = partial
      ? `DGT eTraffic normalization rejected ${parsed.rejected.length} of ${parsed.sourceItemCount} source items`
      : null;
    await client.query(
      `UPDATE data_sources SET integration_status = $1, last_success_at = now(),
        last_error_at = CASE WHEN $2 THEN now() ELSE NULL END,
        last_error_message = $3, updated_at = now() WHERE id = 'dgt-ettraffic'`,
      [partial ? "DEGRADED" : "ACTIVE", partial, sourceError]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("DGT eTraffic normalization persistence failed", {
      rawRecordId: row.id,
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    throw error;
  } finally {
    client.release();
  }

  return {
    rawRecordId: row.id, sourceId: "dgt-ettraffic", parserVersion: parser.parserVersion,
    sourceItems: parsed.sourceItemCount, accepted: parsed.records.length,
    rejected: parsed.rejected.length, warnings: parsed.warnings.length,
    eventsInserted: insertedEvents, eventsUpdated: updatedEvents,
    historySnapshotsInserted,
    diagnostics: { rejected: parsed.rejected, warnings: parsed.warnings }
  };
}
