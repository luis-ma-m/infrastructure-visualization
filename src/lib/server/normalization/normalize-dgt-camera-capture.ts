import { getPool } from "@/lib/server/db";
import { DgtCameraCatalogParserV1 } from "@/lib/server/parsers/dgt-cameras-v1";
import type { RawRecordForParsing } from "@/lib/server/parsers/types";

export interface CameraRawRecordRow {
  id: string;
  source_id: string;
  ingestion_run_id: string | null;
  payload_bytes: Buffer;
  content_type: string;
  fetched_at: Date | string;
  source_updated_at: Date | string | null;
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
      "UPDATE data_sources SET integration_status = 'DEGRADED', last_error_at = now(), last_error_message = $2, updated_at = now() WHERE id = 'dgt-cameras'",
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
    for (const camera of parsed.records) {
      const saved = await client.query(
        `INSERT INTO traffic_cameras (
          source_id, raw_record_id, external_id, road_name, kilometer_point, direction,
          latitude, longitude, geometry, province_code, source_date, image_url, image_external_id,
          source_properties, catalog_presence_status, last_seen_in_catalog_at, last_catalog_processed_at
        ) VALUES (
          'dgt-cameras', $1, $2, $3, $4, $5, $6, $7,
          ST_SetSRID(ST_MakePoint($8, $9), 4326), $10, $11, $12, $13, $14::jsonb,
          'PRESENT', now(), now()
        )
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
        [
          row.id, camera.externalId, camera.roadName, camera.kilometerPoint,
          camera.direction, camera.latitude, camera.longitude, camera.longitude,
          camera.latitude, camera.provinceCode, camera.sourceDate, camera.imageUrl,
          camera.imageExternalId, JSON.stringify(camera.sourceProperties)
        ]
      );
      if (saved.rows[0]?.inserted) inserted += 1;
      else updated += 1;
    }

    // Only a non-empty, completely accepted catalogue is strong enough evidence to mark
    // missing cameras as temporarily absent. Rows are never deleted.
    if (parsed.sourceItemCount > 0 && parsed.rejected.length === 0 && parsed.records.length === parsed.sourceItemCount) {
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
      `UPDATE data_sources SET integration_status = $2,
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
