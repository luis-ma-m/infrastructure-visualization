import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
import { normalizeDgtEtrafficCapture } from "@/lib/server/normalization/normalize-dgt-ettraffic-capture";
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
    `SELECT id, source_id, ingestion_run_id, payload_bytes, content_type, fetched_at, source_updated_at, content_hash, processing_status, parser_version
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

  try {
    const result = await normalizeDgtEtrafficCapture({
      id: String(row.id),
      source_id: String(row.source_id),
      ingestion_run_id: row.ingestion_run_id ? String(row.ingestion_run_id) : null,
      payload_bytes: row.payload_bytes as Buffer,
      content_type: String(row.content_type),
      fetched_at: row.fetched_at as Date,
      source_updated_at: row.source_updated_at as Date | null,
      content_hash: String(row.content_hash),
      processing_status: row.processing_status as "PENDING" | "PROCESSED" | "FAILED" | "IGNORED",
      parser_version: row.parser_version ? String(row.parser_version) : null
    });
    return NextResponse.json(result);
  } catch (error) {
    console.error("DGT eTraffic normalization failed", {
      rawRecordId,
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    return NextResponse.json({
      error: "DGT eTraffic normalization failed. The immutable raw capture was retained for retry."
    }, { status: 422 });
  }
}
