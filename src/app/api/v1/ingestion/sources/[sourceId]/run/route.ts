import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { DgtSrtiConnector } from "@/lib/server/connectors/dgt-srti";
import { DgtEtrafficConnector } from "@/lib/server/connectors/dgt-ettraffic";
import { DgtCameraCatalogConnector } from "@/lib/server/connectors/dgt-cameras";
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

    const connector = sourceId === "dgt-srti"
      ? new DgtSrtiConnector(typeof source.rows[0].endpoint === "string" ? source.rows[0].endpoint : undefined)
      : sourceId === "dgt-ettraffic"
        ? new DgtEtrafficConnector()
        : new DgtCameraCatalogConnector();

    const result = await runSourceIngestion(connector);
    return NextResponse.json({
      data: result,
      processing: "PENDING_NORMALIZATION"
    }, { status: 201 });
  } catch (error) {
    console.error("DGT source capture failed", {
      sourceId,
      errorName: error instanceof Error ? error.name : "UnknownError"
    });
    return NextResponse.json({ error: "Source capture failed. Check the source run diagnostics." }, { status: 502 });
  }
}
