export interface ConnectorMetadata {
  sourceId: string;
  provider: string;
  name: string;
  endpoint: string;
  format: string;
  coverage: string;
  updateIntervalSeconds?: number;
  license?: string;
}

export interface RawCapture {
  payload: Buffer;
  contentType: string;
  fetchedAt: Date;
  sourceUpdatedAt: Date | null;
  metadata: Record<string, string | number | null>;
}

export interface SourceHealth {
  healthy: boolean;
  checkedAt: Date;
  statusCode?: number;
  latencyMs: number;
  error?: string;
}

export interface DataSourceConnector {
  readonly sourceId: string;
  getMetadata(): ConnectorMetadata;
  fetchLatest(): Promise<RawCapture>;
  healthCheck(): Promise<SourceHealth>;
}
