import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_CONTROL = "public, max-age=60, s-maxage=60, stale-while-revalidate=120";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const FRESH_METADATA_SECONDS = 60;

function notModified(headers: Record<string, string> = {}) {
  return new Response(null, { status: 304, headers: { "cache-control": CACHE_CONTROL, ...headers } });
}

async function updateImageFailure(cameraId: string, status: "UNAVAILABLE" | "ERROR", message: string) {
  await getPool().query(
    `UPDATE traffic_cameras
     SET image_status = $2, image_checked_at = now(), image_error = $3
     WHERE source_id = 'dgt-cameras' AND external_id = $1`,
    [cameraId, status, message.slice(0, 500)]
  ).catch(() => undefined);
}

export async function GET(request: Request, context: { params: Promise<{ cameraId: string }> }) {
  const { cameraId } = await context.params;
  if (!/^\d{1,8}$/.test(cameraId) || Number(cameraId) < 2) {
    return NextResponse.json({ error: "Invalid camera id." }, { status: 400 });
  }

  let camera;
  try {
    const result = await getPool().query(
      `SELECT image_external_id, image_etag, image_last_modified, image_fetched_at,
        image_status, image_content_hash
       FROM traffic_cameras WHERE source_id = 'dgt-cameras' AND external_id = $1`,
      [cameraId]
    );
    if (!result.rowCount) return new NextResponse(null, { status: 404 });
    camera = result.rows[0];
  } catch {
    return NextResponse.json({ error: "Camera catalogue is unavailable." }, { status: 503 });
  }

  const imageId = String(camera.image_external_id);
  if (!/^\d{1,8}$/.test(imageId) || !Number.isSafeInteger(Number(imageId)) || Number(imageId) < 2) {
    return NextResponse.json({ error: "Camera image reference is invalid." }, { status: 502 });
  }

  const clientEtag = request.headers.get("if-none-match");
  const cachedEtag = typeof camera.image_etag === "string" ? camera.image_etag : null;
  const fetchedAt = camera.image_fetched_at ? new Date(camera.image_fetched_at) : null;
  const metadataAgeSeconds = fetchedAt ? (Date.now() - fetchedAt.getTime()) / 1000 : Infinity;
  const clientHasCachedVersion = Boolean(
    clientEtag && cachedEtag &&
    clientEtag.split(",").map((value) => value.trim()).some((value) => value === cachedEtag || value === "*")
  );

  // Browser conditional requests can be answered without contacting DGT while the
  // image metadata is still fresh. No image bytes are stored in Postgres.
  if (clientHasCachedVersion && metadataAgeSeconds <= FRESH_METADATA_SECONDS) {
    await getPool().query(
      "UPDATE traffic_cameras SET image_checked_at = now() WHERE source_id = 'dgt-cameras' AND external_id = $1",
      [cameraId]
    ).catch(() => undefined);
    return notModified({
      etag: cachedEtag!,
      "x-camera-image-status": String(camera.image_status ?? "AVAILABLE"),
      ...(camera.image_content_hash ? { "x-image-content-sha256": String(camera.image_content_hash) } : {})
    });
  }

  const imageUrl = `https://etraffic.dgt.es/camarasEtraffic/${imageId}.jpg`;
  const headers: Record<string, string> = {
    accept: "image/jpeg",
    "user-agent": "RoadIntelligencePlatform/0.1"
  };
  if (cachedEtag) headers["if-none-match"] = cachedEtag;
  if (typeof camera.image_last_modified === "string") headers["if-modified-since"] = camera.image_last_modified;

  try {
    let upstream = await fetch(imageUrl, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
      cache: "no-store"
    });

    if (upstream.status === 304) {
      await getPool().query(
        "UPDATE traffic_cameras SET image_checked_at = now(), image_error = NULL WHERE source_id = 'dgt-cameras' AND external_id = $1",
        [cameraId]
      );
      if (clientHasCachedVersion && cachedEtag) {
        return notModified({
          etag: cachedEtag,
          "x-camera-image-status": "AVAILABLE",
          ...(fetchedAt ? { "x-image-fetched-at": fetchedAt.toISOString() } : {})
        });
      }
      // A cold client/CDN has no stored image body. Retry unconditionally instead
      // of returning 304 without an entity it can reuse.
      upstream = await fetch(imageUrl, {
        headers: { accept: "image/jpeg", "user-agent": "RoadIntelligencePlatform/0.1" },
        redirect: "error",
        signal: AbortSignal.timeout(12_000),
        cache: "no-store"
      });
    }

    if (upstream.status === 404) {
      await updateImageFailure(cameraId, "UNAVAILABLE", "DGT returned HTTP 404 for this camera image");
      return new NextResponse(null, { status: 404, headers: { "cache-control": "public, max-age=15, s-maxage=15" } });
    }
    if (!upstream.ok) {
      await updateImageFailure(cameraId, "ERROR", `DGT returned HTTP ${upstream.status}`);
      return new NextResponse(null, { status: 502 });
    }

    const contentType = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "image/jpeg") {
      await upstream.body?.cancel();
      await updateImageFailure(cameraId, "ERROR", `Unexpected image content type: ${contentType ?? "missing"}`);
      return NextResponse.json({ error: "DGT returned an unexpected camera image format." }, { status: 502 });
    }
    const length = Number(upstream.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) {
      await upstream.body?.cancel();
      await updateImageFailure(cameraId, "ERROR", "Camera image exceeds the 8 MiB limit");
      return NextResponse.json({ error: "Camera image exceeds the size limit." }, { status: 502 });
    }

    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
      await updateImageFailure(cameraId, "ERROR", "Camera image is empty or exceeds the 8 MiB limit");
      return NextResponse.json({ error: "Camera image is empty or exceeds the size limit." }, { status: 502 });
    }

    const contentHash = createHash("sha256").update(bytes).digest("hex");
    const etag = upstream.headers.get("etag") ?? `"${contentHash}"`;
    const lastModified = upstream.headers.get("last-modified");
    await getPool().query(
      `UPDATE traffic_cameras SET
        image_status = 'AVAILABLE', image_checked_at = now(), image_fetched_at = now(),
        image_etag = $2, image_last_modified = $3, image_content_hash = $4,
        image_content_length = $5, image_error = NULL
       WHERE source_id = 'dgt-cameras' AND external_id = $1`,
      [cameraId, etag, lastModified, contentHash, bytes.length]
    );

    return new NextResponse(bytes, {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": CACHE_CONTROL,
        etag,
        "x-image-fetched-at": new Date().toISOString(),
        "x-image-content-sha256": contentHash,
        "x-camera-image-status": "AVAILABLE",
        "x-content-type-options": "nosniff",
        ...(lastModified ? { "last-modified": lastModified, "x-source-last-modified": lastModified } : {})
      }
    });
  } catch (error) {
    await updateImageFailure(cameraId, "ERROR", error instanceof Error ? error.message : "Unknown camera image error");
    return NextResponse.json({ error: "DGT camera image is temporarily unavailable." }, { status: 502 });
  }
}
