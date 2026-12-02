export type SourceOperationalStatus =
  | "DISABLED"
  | "HEALTHY"
  | "DEGRADED"
  | "FAILED"
  | "STALE"
  | "PROCESSING"
  | "PENDING";

export interface SourceHealthInput {
  enabled: boolean;
  processingJobs: number;
  runningIngestionRuns: number;
  consecutiveFailures: number;
  lastProcessedCaptureAt: string | Date | null;
  intervalSeconds: number | null;
  failedJobs: number;
  rejectedRecords24h: number;
}

export function deriveSourceStatus(input: SourceHealthInput, now = Date.now()): SourceOperationalStatus {
  if (!input.enabled) return "DISABLED";
  if (input.processingJobs > 0 || input.runningIngestionRuns > 0) return "PROCESSING";
  if (input.consecutiveFailures >= 3) return "FAILED";

  if (input.lastProcessedCaptureAt && input.intervalSeconds && input.intervalSeconds > 0) {
    const lastProcessed = new Date(input.lastProcessedCaptureAt).getTime();
    if (Number.isFinite(lastProcessed)) {
      const staleAfterSeconds = Math.max(input.intervalSeconds * 2, 600);
      if ((now - lastProcessed) / 1000 > staleAfterSeconds) return "STALE";
    }
  }

  if (input.failedJobs > 0 || input.rejectedRecords24h > 0) return "DEGRADED";
  if (input.lastProcessedCaptureAt) return "HEALTHY";
  return "PENDING";
}

export function sourceStaleAfterSeconds(intervalSeconds: number | null): number | null {
  if (!intervalSeconds || intervalSeconds <= 0) return null;
  return Math.max(intervalSeconds * 2, 600);
}
