import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ cameraId: string }> }) {
  const { cameraId } = await context.params;
  if (!/^\\d{1,8}$/.test(cameraId) || Number(cameraId) < 2) {
    return NextResponse.json({ error: "Invalid camera id." }, { status: 400 });
  }

  let imageId: string;
  try {
    const camera = await getPool().query(
      "SELECT image_external_id FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id = $1",
      [cameraId]
    );
    if (!camera.rowCount) return new NextResponse(null, { status: 404 });
    imageId = String(camera.rows[0].image_external_id);
  } catch {
    return NextResponse.json({ error: "Camera catalogue is unavailable." }, { status: 503 });
  }

  if (!/^\\d{1,8}$/.test(imageId) || !Number.isSafeInteger(Number(imageId)) || Number(imageId) < 2) {
    return NextResponse.json({ error: "Camera image reference is invalid." }, { status: 502 });
  }

  try {
    const upstream = await fetch(`https://etraffic.dgt.es/camarasEtraffic/${imageId}.jpg`, {
      headers: { accept: "image/jpeg", "user-agent": "RoadIntelligencePlatform/0.1" },
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
      cache: "no-store"
    });
    if (!upstream.ok) return new NextResponse(null, { status: upstream.status === 404 ? 404 : 502 });
    const contentType = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "image/jpeg") {
      await upstream.body?.cancel();
      return NextResponse.json({ error: "DGT returned an unexpected camera image format." }, { status: 502 });
    }
    const length = Number(upstream.headers.get("content-length"));
    if (Number.isFinite(length) && length > 8 * 1024 * 1024) {
      await upstream.body?.cancel();
      return NextResponse.json({ error: "Camera image exceeds the size limit." }, { status: 502 });
    }
    const bytes = await upstream.arrayBuffer();
    if (bytes.byteLength > 8 * 1024 * 1024) return NextResponse.json({ error: "Camera image exceeds the size limit." }, { status: 502 });
    return new NextResponse(bytes, {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "public, max-age=20, s-maxage=20, stale-while-revalidate=30",
        "x-content-type-options": "nosniff"
      }
    });
  } catch {
    return NextResponse.json({ error: "DGT camera image is temporarily unavailable." }, { status: 502 });
  }
}
