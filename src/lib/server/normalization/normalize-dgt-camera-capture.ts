import { getPool } from "../db.ts";
import { DgtCameraCatalogParserV1 } from "../parsers/dgt-cameras-v1.ts";
import type { RawRecordForParsing } from "../parsers/types.ts";

export interface CameraRawRecordRow {
  id: string;
  source_id: string;
  ingestion_run_id: string | null;
  payload_bytes: Buffer;
  content_type: string;
  fetched_at: Date | string;
  source_updated_at: Date | string | null;
  processing_status?: "PENDING" | "PROCESSED" | "FAILED" | "IGNORED";
  parser_version?: string | null;
}

export async function normalizeDgtCameraCapture(row: CameraRawRecordRow) {
  const parser = new DgtCameraCatalogParserV1();
  if (!parser.supports(row.content_type)) {
    throw new Error("DGT camera raw capture content type is not supported");
  }

  const input: RawRecordForParsing = {
    rawRecordId: row.id,
    sourceId: row.source_id,
    payload: row.payload_bytes,
    contentType: row.content_type,
    fetchedAt: new Date(row.fetched_at),
    sourceUpdatedAt: row.source_updated_at ? new Date(row.source_updated_at) : null
  };

  let parsed;
  try {
    parsed = await parser.parse(input);
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 1000) : "Camera parser failed";
    await getPool().query(
      "UPDATE raw_records SET processing_status = 'FAILED', processing_error = $2, parser_version = $3 WHERE id = $1",
      [row.id, message, parser.parserVersion]
    );
    if (row.ingestion_run_id) {
      await getPool().query(
        "UPDATE ingestion_runs SET status = 'FAILED', finished_at = now(), error_message = $2 WHERE id = $1",
        [row.ingestion_run_id, message]
      );
    }
    await getPool().query(
      "UPDATE data_sources SET integration_status = 'DEGRADED', last_error_at = now(), last_error_message = $1, updated_at = now() WHERE id = 'dgt-cameras'",
      [message]
    );
    throw error;
  }

  const client = await getPool().connect();
  let inserted = 0;
  let updated = 0;
  let absentMarked = 0;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('dgt-cameras'), 0)");
    const currentRaw = await client.query(
      "SELECT processing_status, parser_version FROM raw_records WHERE id = $1 FOR UPDATE",
      [row.id]
    );
    if (!currentRaw.rowCount) throw new Error("Camera raw capture no longer exists");

    if (currentRaw.rows[0].processing_status === "PROCESSED" && currentRaw.rows[0].parser_version === parser.parserVersion) {
      const priorRun = row.ingestion_run_id
        ? await client.query("SELECT records_fetched, records_inserted, records_updated, metadata FROM ingestion_runs WHERE id = $1", [row.ingestion_run_id])
        : { rows: [] };
      const prior = priorRun.rows[0];
      const metadata = prior?.metadata ?? {};
      await client.query("COMMIT");
      return {
        rawRecordId: row.id, sourceId: "dgt-cameras", parserVersion: parser.parserVersion,
        sourceItems: prior?.records_fetched ?? 0,
        accepted: metadata.accepted ?? ((prior?.records_inserted ?? 0) + (prior?.records_updated ?? 0)),
        rejected: Array.isArray(metadata.rejected) ? metadata.rejected.length : 0,
        warnings: Array.isArray(metadata.warnings) ? metadata.warnings.length : 0,
        camerasInserted: prior?.records_inserted ?? 0,
        camerasUpdated: prior?.records_updated ?? 0,
        camerasMarkedNotSeen: metadata.absentMarked ?? 0,
        replayed: true,
        diagnostics: { rejected: metadata.rejected ?? [], warnings: metadata.warnings ?? [] }
      };
    }

    const latestProcessed = await client.query(
      `SELECT MAX(fetched_at) AS latest FROM raw_records
       WHERE source_id = 'dgt-cameras' AND processing_status = 'PROCESSED' AND id <> $1`,
      [row.id]
    );
    const latestAt = latestProcessed.rows[0]?.latest ? new Date(latestProcessed.rows[0].latest).getTime() : 0;
    if (latestAt > new Date(row.fetched_at).getTime()) {
      await client.query(
        "UPDATE raw_records SET processing_status = 'PROCESSED', processing_error = NULL, parser_version = $2 WHERE id = $1",
        [row.id, parser.parserVersion]
      );
      if (row.ingestion_run_id) {
        await client.query(
          `UPDATE ingestion_runs SET status = 'SUCCEEDED', finished_at = now(),
            metadata = metadata || $2::jsonb WHERE id = $1`,
          [row.ingestion_run_id, JSON.stringify({ parserVersion: parser.parserVersion, skippedStaleCapture: true })]
        );
      }
      await client.query("COMMIT");
      return {
        rawRecordId: row.id, sourceId: "dgt-cameras", parserVersion: parser.parserVersion,
        sourceItems: parsed.sourceItemCount, accepted: parsed.records.length,
        rejected: parsed.rejected.length, warnings: parsed.warnings.length,
        camerasInserted: 0, camerasUpdated: 0, camerasMarkedNotSeen: 0,
        skippedStaleCapture: true,
        diagnostics: { rejected: parsed.rejected, warnings: parsed.warnings }
      };
    }

    // Persist cameras in batches instead of issuing one round-trip per camera.
    // The live DGT catalogue is much larger than the synthetic fixtures; a single
    // INSERT .. SELECT keeps the transaction bounded and avoids worker timeouts.
    const batchSize = 500;
    for (let offset = 0; offset < parsed.records.length; offset += batchSize) {
      const batch = parsed.records.slice(offset, offset + batchSize).map((camera) => ({
        external_id: camera.externalId,
        road_name: camera.roadName,
        kilometer_point: camera.kilometerPoint,
        direction: camera.direction,
        latitude: camera.latitude,
        longitude: camera.longitude,
        province_code: camera.provinceCode,
        source_date: camera.sourceDate,
        image_url: camera.imageUrl,
        image_external_id: camera.imageExternalId,
        source_properties: camera.sourceProperties
      }));
      const saved = await client.query(
        `WITH incoming AS (
          SELECT * FROM jsonb_to_recordset($2::jsonb) AS camera(
            external_id text,
            road_name text,
            kilometer_point numeric(10,3),
            direction text,
            latitude double precision,
            longitude double precision,
            province_code text,
            source_date text,
            image_url text,
            image_external_id text,
            source_properties jsonb
          )
        )
        INSERT INTO traffic_cameras (
          source_id, raw_record_id, external_id, road_name, kilometer_point, direction,
          latitude, longitude, geometry, province_code, source_date, image_url, image_external_id,
          source_properties, catalog_presence_status, last_seen_in_catalog_at, last_catalog_processed_at
        )
        SELECT
          'dgt-cameras', $1, camera.external_id, camera.road_name, camera.kilometer_point, camera.direction,
          camera.latitude, camera.longitude,
          ST_SetSRID(ST_MakePoint(camera.longitude, camera.latitude), 4326),
          camera.province_code, camera.source_date, camera.image_url, camera.image_external_id,
          camera.source_properties, 'PRESENT', now(), now()
        FROM incoming AS camera
        ON CONFLICT (source_id, external_id) DO UPDATE SET
          raw_record_id = EXCLUDED.raw_record_id,
          road_name = EXCLUDED.road_name,
          kilometer_point = EXCLUDED.kilometer_point,
          direction = EXCLUDED.direction,
          latitude = EXCLUDED.latitude,
          longitude = EXCLUDED.longitude,
          geometry = EXCLUDED.geometry,
          province_code = EXCLUDED.province_code,
          source_date = EXCLUDED.source_date,
          image_url = EXCLUDED.image_url,
          image_external_id = EXCLUDED.image_external_id,
          source_properties = EXCLUDED.source_properties,
          catalog_presence_status = 'PRESENT',
          last_seen_in_catalog_at = now(),
          last_catalog_processed_at = now(),
          image_status = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN 'UNKNOWN' ELSE traffic_cameras.image_status END,
          image_checked_at = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN NULL ELSE traffic_cameras.image_checked_at END,
          image_fetched_at = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN NULL ELSE traffic_cameras.image_fetched_at END,
          image_etag = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN NULL ELSE traffic_cameras.image_etag END,
          image_last_modified = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN NULL ELSE traffic_cameras.image_last_modified END,
          image_content_hash = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN NULL ELSE traffic_cameras.image_content_hash END,
          image_content_length = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN NULL ELSE traffic_cameras.image_content_length END,
          image_error = CASE
            WHEN traffic_cameras.image_external_id IS DISTINCT FROM EXCLUDED.image_external_id
              OR traffic_cameras.image_url IS DISTINCT FROM EXCLUDED.image_url
            THEN NULL ELSE traffic_cameras.image_error END,
          updated_at = now()
        RETURNING (xmax = 0) AS inserted`,
        [row.id, JSON.stringify(batch)]
      );
      const batchInserted = saved.rows.filter((camera) => camera.inserted).length;
      inserted += batchInserted;
      updated += saved.rows.length - batchInserted;
    }

    // A non-empty valid subset is not proof of a complete provider catalogue.
    // Only an explicit, trusted completeness marker from the capture metadata can
    // authorize NOT_SEEN transitions. The current DGT JSON connector does not set it.
    const captureMetadata = row.ingestion_run_id
      ? await client.query("SELECT metadata->>'catalogueComplete' AS catalogue_complete FROM ingestion_runs WHERE id = $1", [row.ingestion_run_id])
      : { rows: [] };
    const catalogueCompletenessProven = captureMetadata.rows[0]?.catalogue_complete === "true";
    if (
      catalogueCompletenessProven &&
      parsed.sourceItemCount > 0 &&
      parsed.rejected.length === 0 &&
      parsed.records.length === parsed.sourceItemCount
    ) {
      const ids = parsed.records.map((camera) => camera.externalId);
      const absent = await client.query(
        `UPDATE traffic_cameras
         SET catalog_presence_status = 'NOT_SEEN', last_catalog_processed_at = now(), updated_at = now()
         WHERE source_id = 'dgt-cameras' AND NOT (external_id = ANY($1::text[]))
         RETURNING id`,
        [ids]
      );
      absentMarked = absent.rowCount ?? 0;
    }

    await client.query(
      "UPDATE raw_records SET processing_status = 'PROCESSED', processing_error = NULL, parser_version = $2 WHERE id = $1",
      [row.id, parser.parserVersion]
    );
    if (row.ingestion_run_id) {
      await client.query(
        `UPDATE ingestion_runs SET status = $2, finished_at = now(),
          records_fetched = $3, records_inserted = $4, records_updated = $5,
          metadata = metadata || $6::jsonb
         WHERE id = $1`,
        [
          row.ingestion_run_id,
          parsed.rejected.length ? "PARTIAL" : "SUCCEEDED",
          parsed.sourceItemCount,
          inserted,
          updated,
          JSON.stringify({
            parserVersion: parser.parserVersion,
            accepted: parsed.records.length,
            rejected: parsed.rejected,
            warnings: parsed.warnings,
            absentMarked
          })
        ]
      );
    }
    await client.query(
      `UPDATE data_sources SET integration_status = $1,
        last_success_at = now(), last_error_at = NULL, last_error_message = NULL, updated_at = now()
       WHERE id = 'dgt-cameras'`,
      [parsed.rejected.length ? "DEGRADED" : "ACTIVE"]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return {
    rawRecordId: row.id,
    sourceId: "dgt-cameras",
    parserVersion: parser.parserVersion,
    sourceItems: parsed.sourceItemCount,
    accepted: parsed.records.length,
    rejected: parsed.rejected.length,
    warnings: parsed.warnings.length,
    camerasInserted: inserted,
    camerasUpdated: updated,
    camerasMarkedNotSeen: absentMarked,
    diagnostics: { rejected: parsed.rejected, warnings: parsed.warnings }
  };
}
