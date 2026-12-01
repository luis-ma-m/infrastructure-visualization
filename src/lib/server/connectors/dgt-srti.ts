import type { ConnectorMetadata, DataSourceConnector, RawCapture, SourceHealth } from "./types";

const DEFAULT_ENDPOINT = "https://infocar.dgt.es/datex2/lod/dgt/incidencias.rdf";
const MAX_PAYLOAD_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;

function validateEndpoint(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "infocar.dgt.es" ||
    url.pathname !== "/datex2/lod/dgt/incidencias.rdf" ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new Error("DGT SRTI endpoint is outside the explicitly approved host and path.");
  }
  return url;
}

function sourceTimestamp(value: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function readLimitedBody(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("DGT SRTI response has no readable body");
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PAYLOAD_BYTES) {
        await reader.cancel();
        throw new Error(`DGT SRTI payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

export class DgtSrtiConnector implements DataSourceConnector {
  readonly sourceId = "dgt-srti";
  private readonly endpoint: URL;

  constructor(endpoint = process.env.DGT_SRTI_ENDPOINT ?? DEFAULT_ENDPOINT) {
    this.endpoint = validateEndpoint(endpoint);
  }

  getMetadata(): ConnectorMetadata {
    return {
      sourceId: this.sourceId,
      provider: "Dirección General de Tráfico",
      name: "DGT SRTI",
      endpoint: this.endpoint.toString(),
      format: "RDF/XML · Linked Data DATEX II",
      coverage: "Spain, excluding Catalonia and the Basque Country",
      updateIntervalSeconds: 300,
      license: "Creative Commons Attribution (version to be confirmed in source terms)"
    };
  }

  async fetchLatest(): Promise<RawCapture> {
    const response = await fetch(this.endpoint, {
      method: "GET",
      headers: {
        accept: "application/rdf+xml, application/xml;q=0.9, text/xml;q=0.8",
        "cache-control": "no-cache",
        "user-agent": "RoadIntelligencePlatform/0.1 (+https://github.com/luis-ma-m/infrastructure-visualization)"
      },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (!response.ok) throw new Error(`DGT SRTI returned HTTP ${response.status}`);

    const contentType = response.headers.get("content-type") ?? "";
    const mediaType = contentType.split(";")[0].trim().toLowerCase();
    if (!["application/rdf+xml", "application/xml", "text/xml"].includes(mediaType)) {
      throw new Error(`Unexpected DGT SRTI content type: ${contentType || "missing"}`);
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_PAYLOAD_BYTES) {
      throw new Error(`DGT SRTI payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
    }

    const payload = await readLimitedBody(response);
    if (payload.length === 0) throw new Error("DGT SRTI returned an empty payload");

    const fetchedAt = new Date();
    const lastModified = response.headers.get("last-modified");
    return {
      payload,
      contentType,
      fetchedAt,
      sourceUpdatedAt: sourceTimestamp(lastModified),
      metadata: {
        endpoint: this.endpoint.toString(),
        httpStatus: response.status,
        etag: response.headers.get("etag"),
        lastModified,
        contentLength: payload.length
      }
    };
  }

  async healthCheck(): Promise<SourceHealth> {
    const checkedAt = new Date();
    const started = Date.now();
    try {
      let response = await fetch(this.endpoint, {
        method: "HEAD",
        headers: { accept: "application/rdf+xml, application/xml;q=0.9" },
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (response.status === 405 || response.status === 501) {
        response = await fetch(this.endpoint, {
          method: "GET",
          headers: { accept: "application/rdf+xml, application/xml;q=0.9" },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
        await response.body?.cancel();
      }
      return {
        healthy: response.ok,
        checkedAt,
        statusCode: response.status,
        latencyMs: Date.now() - started,
        ...(response.ok ? {} : { error: `HTTP ${response.status}` })
      };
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
