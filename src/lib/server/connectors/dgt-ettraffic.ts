import type { ConnectorMetadata, DataSourceConnector, RawCapture, SourceHealth } from "./types.ts";

const ENDPOINT = "https://etraffic.dgt.es/etrafficWEB/api/cache/getFilteredData";
const ORIGIN = "https://etraffic.dgt.es";
const REFERER = "https://etraffic.dgt.es/etrafficWEB/";
const MAX_PAYLOAD_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 25_000;

export const DGT_ETRAFFIC_FILTERS = {
  filtrosVia: [
    "Carreteras cortadas",
    "Tráfico lento",
    "Circulación restringida",
    "Desvíos y embolsamientos",
    "Otras vialidades"
  ],
  filtrosCausa: [
    "Obras",
    "Accidente",
    "Meteorológicos",
    "Restricciones de circulación",
    "Otras incidencias"
  ]
} as const;

async function readLimitedBody(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("DGT eTraffic response has no readable body");
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PAYLOAD_BYTES) {
        await reader.cancel();
        throw new Error("DGT eTraffic response exceeds the 20 MiB limit");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export class DgtEtrafficConnector implements DataSourceConnector {
  readonly sourceId = "dgt-ettraffic";

  getMetadata(): ConnectorMetadata {
    return {
      sourceId: this.sourceId,
      provider: "Dirección General de Tráfico",
      name: "DGT eTraffic incidents",
      endpoint: ENDPOINT,
      format: "POST JSON · Base64 + XOR encoded JSON",
      coverage: "Spain",
      license: "To be verified with DGT before redistribution"
    };
  }

  async fetchLatest(): Promise<RawCapture> {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        accept: "text/plain, application/json, */*",
        "content-type": "application/json",
        origin: ORIGIN,
        referer: REFERER,
        "cache-control": "no-cache",
        "user-agent": "RoadIntelligencePlatform/0.1"
      },
      body: JSON.stringify(DGT_ETRAFFIC_FILTERS),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`DGT eTraffic returned HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") ?? "application/octet-stream";
    if (!/^(text\/plain|application\/json|application\/octet-stream)(\s*;|$)/i.test(contentType.trim())) {
      await response.body?.cancel();
      throw new Error(`DGT eTraffic returned an unsupported content type: ${contentType}`);
    }
    const payload = await readLimitedBody(response);
    if (!payload.length) throw new Error("DGT eTraffic returned an empty payload");
    return {
      payload,
      contentType,
      fetchedAt: new Date(),
      sourceUpdatedAt: null,
      metadata: {
        endpoint: ENDPOINT,
        httpStatus: response.status,
        contentLength: payload.length,
        requestFilters: JSON.stringify(DGT_ETRAFFIC_FILTERS),
        responseEtag: response.headers.get("etag"),
        lastModified: response.headers.get("last-modified")
      }
    };
  }

  async healthCheck(): Promise<SourceHealth> {
    const checkedAt = new Date();
    const started = Date.now();
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, referer: REFERER },
        body: JSON.stringify({ filtrosVia: ["Carreteras cortadas"], filtrosCausa: ["Obras"] }),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      await response.body?.cancel();
      return { healthy: response.ok, checkedAt, statusCode: response.status, latencyMs: Date.now() - started };
    } catch (error) {
      return {
        healthy: false,
        checkedAt,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : "Unknown connector health error"
      };
    }
  }
}
