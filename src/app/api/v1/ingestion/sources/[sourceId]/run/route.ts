import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { DgtSrtiConnector } from "@/lib/server/connectors/dgt-srti";
import { DgtEtrafficConnector } from "@/lib/server/connectors/dgt-ettraffic";
import { DgtCameraCatalogConnector } from "@/lib/server/connectors/dgt-cameras";
import { DgtCameraCatalogParserV1 } from "@/lib/server/parsers/dgt-cameras-v1";
import { runSourceIngestion } from "@/lib/server/ingestion/run-source-ingestion";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function hasValidToken(request: NextRequest): boolean {
  const expected = process.env.INGESTION_API_TOKEN;
  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!expected || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

export async function POST(request: NextRequest, context: { params: Promise<{ sourceId: string }> }) {
  if (!process.env.INGESTION_API_TOKEN) {
    return NextResponse.json({ error: "Ingestion endpoint is not configured." }, { status: 503 });
  }
  if (!hasValidToken(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const { sourceId } = await context.params;
  if (!["dgt-srti", "dgt-ettraffic", "dgt-cameras"].includes(sourceId)) {
    return NextResponse.json({ error: "No connector is registered for this source." }, { status: 501 });
  }

  try {
    const source = await getPool().query(
      "SELECT endpoint, enabled FROM data_sources WHERE id = $1",
      [sourceId]
    );
    if (!source.rowCount) return NextResponse.json({ error: "Source not found." }, { status: 404 });
    if (!source.rows[0].enabled) {
      return NextResponse.json({ error: "Source is disabled. Enable it explicitly before ingestion." }, { status: 409 });
    }

    let connector;
    if (sourceId === "dgt-srti") {
      connector = new DgtSrtiConnector(typeof source.rows[0].endpoint === "string" ? source.rows[0].endpoint : undefined);
    } else if (sourceId === "dgt-ettraffic") {
      connector = new DgtEtrafficConnector();
    } else {
      connector = new DgtCameraCatalogConnector();
    }

    const result = await runSourceIngestion(connector);
    if (sourceId !== "dgt-cameras") {
      return NextResponse.json({
        data: result,
        processing: "PENDING_NORMALIZATION"
      }, { status: 201 });
    }

    // Parse only after the exact catalogue response has been persisted as an immutable raw record.
    const raw = await getPool().query(
      "SELECT id, source_id, payload_bytes, content_type, fetched_at, source_updated_at FROM raw_records WHERE id = $1",
      [result.rawRecordId]
    );
    if (!raw.rowCount) throw new Error("Persisted DGT camera capture could not be reloaded");
    const row = raw.rows[0];
    const parser = new DgtCameraCatalogParserV1();
    let parsed;
    try {
      parsed = await parser.parse({
        rawRecordId: String(row.id),
        sourceId: String(row.source_id),
        payload: row.payload_bytes as Buffer,
        contentType: String(row.content_type),
        fetchedAt: new Date(row.fetched_at),
        sourceUpdatedAt: row.source_updated_at ? new Date(row.source_updated_at) : null
      });
    } catch (error) {
      await getPool().query(
        "UPDATE raw_records SET processing_status = 'FAILED', processing_error = $2, parser_version = $3 WHERE id = $1",
        [result.rawRecordId, error instanceof Error ? error.message.slice(0, 1000) : "Camera parser failed", parser.parserVersion]
      );
      await getPool().query(
        "UPDATE ingestion_runs SET status = 'FAILED', finished_at = now(), error_message = $2 WHERE id = $1",
        [result.runId, "DGT camera catalogue normalization failed"]
      );
      await getPool().query(
        "UPDATE data_sources SET integration_status = 'DEGRADED', last_error_at = now(), last_error_message = $2, updated_at = now() WHERE id = 'dgt-cameras'",
        [error instanceof Error ? error.message.slice(0, 1000) : "Camera parser failed"]
      );
      throw error;
    }

    const client = await getPool().connect();
    let inserted = 0;
    try {
      await client.query("BEGIN");
      for (const camera of parsed.records) {
        const saved = await client.query(
          `INSERT INTO traffic_cameras (
            source_id, raw_record_id, external_id, road_name, kilometer_point, direction,
            latitude, longitude, geometry, province_code, source_date, image_url, image_external_id, source_properties
          ) VALUES (
            'dgt-cameras', $1, $2, $3, $4, $5, $6, $7,
            ST_SetSRID(ST_MakePoint($8, $9), 4326), $10, $11, $12, $13, $14::jsonb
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
            updated_at = now()
          RETURNING (xmax = 0) AS inserted`,
          [
            result.rawRecordId, camera.externalId, camera.roadName, camera.kilometerPoint,
            camera.direction, camera.latitude, camera.longitude, camera.longitude,
            camera.latitude, camera.provinceCode, camera.sourceDate, camera.imageUrl,
            camera.imageExternalId, JSON.stringify(camera.sourceProperties)
          ]
        );
        if (saved.rows[0]?.inserted) inserted += 1;
      }
      await client.query(
        "UPDATE raw_records SET processing_status = 'PROCESSED', parser_version = $2 WHERE id = $1",
        [result.rawRecordId, parser.parserVersion]
      );
      await client.query(
        `UPDATE ingestion_runs SET status = $2, records_fetched = $3,
          records_inserted = $4, records_updated = $5,
          metadata = metadata || $6::jsonb
         WHERE id = $1`,
        [
          result.runId,
          parsed.rejected.length ? "PARTIAL" : "SUCCEEDED",
          parsed.sourceItemCount,
          inserted,
          parsed.records.length - inserted,
          JSON.stringify({
            parserVersion: parser.parserVersion,
            accepted: parsed.records.length,
            rejected: parsed.rejected,
            warnings: parsed.warnings
          })
        ]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    return NextResponse.json({
      data: result,
      processing: "PROCESSED",
      parserVersion: parser.parserVersion,
      camerasObserved: parsed.sourceItemCount,
      camerasAccepted: parsed.records.length,
      camerasRejected: parsed.rejected.length,
      camerasInserted: inserted,
      camerasUpdated: parsed.records.length - inserted,
      warnings: parsed.warnings.length
    }, { status: 201 });
  } catch (error) {
    console.error("DGT source ingestion failed", {
      sourceId,
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    return NextResponse.json({ error: "Ingestion failed. Check the source run diagnostics." }, { status: 502 });
  }
}
