import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { DgtEtrafficParserV1 } from "@/lib/server/parsers/dgt-ettraffic-v1";
import { normalizeDgtCameraCapture } from "@/lib/server/normalization/normalize-dgt-camera-capture";
import { normalizeDgtSrtiCapture } from "@/lib/server/normalization/normalize-dgt-srti-capture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function hasValidToken(request: NextRequest): boolean {
  const expected = process.env.INGESTION_API_TOKEN;
  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest, context: { params: Promise<{ rawRecordId: string }> }) {
  if (!process.env.INGESTION_API_TOKEN) return NextResponse.json({ error: "Normalization endpoint is not configured." }, { status: 503 });
  if (!hasValidToken(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const { rawRecordId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(rawRecordId)) return NextResponse.json({ error: "Invalid raw record id." }, { status: 400 });

  const pool = getPool();
  const raw = await pool.query(
    `SELECT id, source_id, ingestion_run_id, payload_bytes, content_type, content_hash, fetched_at, source_updated_at, processing_status, parser_version
     FROM raw_records WHERE id = $1`,
    [rawRecordId]
  );
  if (!raw.rowCount) return NextResponse.json({ error: "Raw record not found." }, { status: 404 });
  const row = raw.rows[0];
  if (row.source_id === "dgt-cameras") {
    try {
      const result = await normalizeDgtCameraCapture({
        id: String(row.id),
        source_id: String(row.source_id),
        ingestion_run_id: row.ingestion_run_id ? String(row.ingestion_run_id) : null,
        payload_bytes: row.payload_bytes as Buffer,
        content_type: String(row.content_type),
        content_hash: String(row.content_hash),
        fetched_at: row.fetched_at as Date,
        source_updated_at: row.source_updated_at as Date | null,
        processing_status: row.processing_status as "PENDING" | "PROCESSED" | "FAILED" | "IGNORED",
        parser_version: row.parser_version ? String(row.parser_version) : null
      });
      return NextResponse.json(result);
    } catch (error) {
      console.error("DGT camera normalization failed", {
        rawRecordId,
        errorName: error instanceof Error ? error.name : "UnknownError"
      });
      return NextResponse.json({ error: "Camera normalization failed. The immutable raw capture was retained." }, { status: 422 });
    }
  }
  if (row.source_id === "dgt-srti") {
    try {
      const result = await normalizeDgtSrtiCapture({
        id: String(row.id),
        source_id: String(row.source_id),
        ingestion_run_id: row.ingestion_run_id ? String(row.ingestion_run_id) : null,
        payload_bytes: row.payload_bytes as Buffer,
        content_type: String(row.content_type),
        fetched_at: row.fetched_at as Date,
        source_updated_at: row.source_updated_at as Date | null
      });
      return NextResponse.json(result);
    } catch (error) {
      console.error("DGT SRTI normalization failed", {
        rawRecordId,
        errorName: error instanceof Error ? error.name : "UnknownError"
      });
      return NextResponse.json({ error: "DGT SRTI normalization failed. The immutable raw capture was retained." }, { status: 422 });
    }
  }

  if (row.source_id !== "dgt-ettraffic") {
    return NextResponse.json({ error: "No parser is registered for this raw record source." }, { status: 409 });
  }

  const parser = new DgtEtrafficParserV1();
  if (!parser.supports(String(row.content_type))) {
    return NextResponse.json({ error: "Raw record content type is not supported by this parser." }, { status: 415 });
  }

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
    await pool.query(
      "UPDATE raw_records SET processing_status = 'FAILED', processing_error = $2, parser_version = $3 WHERE id = $1",
      [rawRecordId, error instanceof Error ? error.message.slice(0, 1000) : "Parser failed", parser.parserVersion]
    );
    if (row.ingestion_run_id) {
      await pool.query(
        "UPDATE ingestion_runs SET status = 'FAILED', finished_at = now(), error_message = $2 WHERE id = $1",
        [row.ingestion_run_id, "DGT eTraffic normalization failed"]
      );
    }
    return NextResponse.json({ error: "Normalization failed. The immutable raw capture was retained." }, { status: 422 });
  }

  const client = await pool.connect();
  let historyInserted = 0;
  let insertedEvents = 0;
  try {
    await client.query("BEGIN");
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
        rawRecordId,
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
          rawRecordId,
          event.externalId,
          event.category,
          event.title,
          event.description,
          event.status,
          geometryJson,
          [event.province, event.municipality].filter(Boolean).join(" · ") || null,
          parser.parserVersion,
          JSON.stringify({
            ...event.provenance,
            sourceId: "dgt-ettraffic",
            externalId: event.externalId,
            rawRecordId,
            parserVersion: parser.parserVersion,
            sourceStartTime: event.sourceStartTime,
            sourceTimeZone: "not supplied by source"
          })
        ]
      );
      const roadEventId = String(saved.rows[0].id);
      if (saved.rows[0].inserted) insertedEvents += 1;
      const history = await client.query(
        `INSERT INTO road_event_history (road_event_id, raw_record_id, parser_version, normalized_snapshot)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (road_event_id, raw_record_id, parser_version) DO NOTHING
         RETURNING id`,
        [roadEventId, rawRecordId, parser.parserVersion, JSON.stringify(canonicalSnapshot)]
      );
      if (history.rowCount) historyInserted += 1;
    }

    await client.query(
      "UPDATE raw_records SET processing_status = 'PROCESSED', processing_error = NULL, parser_version = $2 WHERE id = $1",
      [rawRecordId, parser.parserVersion]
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
          insertedEvents,
          parsed.records.length - insertedEvents,
          JSON.stringify({
            parserVersion: parser.parserVersion,
            accepted: parsed.records.length,
            rejected: parsed.rejected,
            warnings: parsed.warnings,
            historySnapshotsInserted: historyInserted
          })
        ]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("DGT eTraffic normalization persistence failed", {
      rawRecordId,
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    return NextResponse.json({ error: "Normalization persistence failed. The raw capture remains available for retry." }, { status: 500 });
  } finally {
    client.release();
  }

  return NextResponse.json({
    rawRecordId,
    sourceId: "dgt-ettraffic",
    parserVersion: parser.parserVersion,
    sourceItems: parsed.sourceItemCount,
    accepted: parsed.records.length,
    rejected: parsed.rejected.length,
    warnings: parsed.warnings.length,
    eventsInserted: insertedEvents,
    eventsUpdated: parsed.records.length - insertedEvents,
    historySnapshotsInserted: historyInserted,
    diagnostics: { rejected: parsed.rejected, warnings: parsed.warnings }
  });
}
