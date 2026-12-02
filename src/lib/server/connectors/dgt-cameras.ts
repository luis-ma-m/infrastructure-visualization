import type { ConnectorMetadata, DataSourceConnector, RawCapture, SourceHealth } from "./types";

const ENDPOINT = "https://www.dgt.es/.content/.assets/json/camaras.json";
const MAX_PAYLOAD_BYTES = 10 * 1024 * 1024;

async function readLimitedBody(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("DGT camera catalogue has no readable body");
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PAYLOAD_BYTES) {
        await reader.cancel();
        throw new Error("DGT camera catalogue exceeds the 10 MiB limit");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export class DgtCameraCatalogConnector implements DataSourceConnector {
  readonly sourceId = "dgt-cameras";

  getMetadata(): ConnectorMetadata {
    return {
      sourceId: this.sourceId,
      provider: "Dirección General de Tráfico",
      name: "DGT traffic cameras",
      endpoint: ENDPOINT,
      format: "JSON catalogue + current JPEG image",
      coverage: "Spain",
      license: "To be verified with DGT before redistribution"
    };
  }

  async fetchLatest(): Promise<RawCapture> {
    const response = await fetch(ENDPOINT, {
      headers: { accept: "application/json", "cache-control": "no-cache", "user-agent": "RoadIntelligencePlatform/0.1" },
      redirect: "error",
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`DGT camera catalogue returned HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("json")) {
      throw new Error(`Unexpected DGT camera catalogue content type: ${contentType || "missing"}`);
    }
    const payload = await readLimitedBody(response);
    if (!payload.length) throw new Error("DGT camera catalogue is empty");
    return {
      payload,
      contentType,
      fetchedAt: new Date(),
      sourceUpdatedAt: null,
      metadata: {
        endpoint: ENDPOINT,
        httpStatus: response.status,
        contentLength: payload.length,
        etag: response.headers.get("etag"),
        lastModified: response.headers.get("last-modified")
      }
    };
  }

  async healthCheck(): Promise<SourceHealth> {
    const checkedAt = new Date();
    const started = Date.now();
    try {
      let response = await fetch(ENDPOINT, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (response.status === 405 || response.status === 501) {
        response = await fetch(ENDPOINT, { redirect: "error", signal: AbortSignal.timeout(15_000) });
        await response.body?.cancel();
      }
      return { healthy: response.ok, checkedAt, statusCode: response.status, latencyMs: Date.now() - started };
    } catch (error) {
      return { healthy: false, checkedAt, latencyMs: Date.now() - started, error: error instanceof Error ? error.message : "Unknown error" };
    }
  }
}
