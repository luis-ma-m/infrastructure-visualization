import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deriveSourceStatus, sourceStaleAfterSeconds } from "../src/lib/server/observability-state.ts";

const base = {
  enabled: true,
  processingJobs: 0,
  runningIngestionRuns: 0,
  consecutiveFailures: 0,
  lastProcessedCaptureAt: "2026-12-02T15:00:00Z",
  intervalSeconds: 300,
  failedJobs: 0,
  rejectedRecords24h: 0
};

test("source status prioritizes disabled over other states", () => {
  assert.equal(deriveSourceStatus({ ...base, enabled: false, consecutiveFailures: 5 }, Date.parse("2026-12-02T15:10:00Z")), "DISABLED");
});

test("processing status takes priority while a job is active", () => {
  assert.equal(deriveSourceStatus({ ...base, processingJobs: 1, consecutiveFailures: 4 }, Date.parse("2026-12-02T15:10:00Z")), "PROCESSING");
});

test("three consecutive failures produce FAILED", () => {
  assert.equal(deriveSourceStatus({ ...base, consecutiveFailures: 3 }, Date.parse("2026-12-02T15:01:00Z")), "FAILED");
});

test("freshness threshold is based on source frequency with a ten minute floor", () => {
  assert.equal(sourceStaleAfterSeconds(300), 600);
  assert.equal(sourceStaleAfterSeconds(3600), 7200);
  assert.equal(sourceStaleAfterSeconds(null), null);
  assert.equal(deriveSourceStatus({ ...base, lastProcessedCaptureAt: "2026-12-02T14:49:00Z" }, Date.parse("2026-12-02T15:00:00Z")), "STALE");
});

test("partial failures or rejected records produce DEGRADED", () => {
  assert.equal(deriveSourceStatus({ ...base, failedJobs: 1 }, Date.parse("2026-12-02T15:01:00Z")), "DEGRADED");
  assert.equal(deriveSourceStatus({ ...base, rejectedRecords24h: 1 }, Date.parse("2026-12-02T15:01:00Z")), "DEGRADED");
});

test("recent processed captures are HEALTHY and no first capture is PENDING", () => {
  assert.equal(deriveSourceStatus(base, Date.parse("2026-12-02T15:01:00Z")), "HEALTHY");
  assert.equal(deriveSourceStatus({ ...base, lastProcessedCaptureAt: null }, Date.parse("2026-12-02T15:01:00Z")), "PENDING");
});

test("observability APIs are paginated and do not expose raw payloads or secrets", async () => {
  const sources = await readFile(new URL("../src/app/api/v1/observability/sources/route.ts", import.meta.url), "utf8");
  const runs = await readFile(new URL("../src/app/api/v1/observability/runs/route.ts", import.meta.url), "utf8");
  const alerts = await readFile(new URL("../src/app/api/v1/observability/alerts/route.ts", import.meta.url), "utf8");
  const worker = await readFile(new URL("../workers/ingestion-worker.mjs", import.meta.url), "utf8");
  assert.match(sources, /limit must be an integer/);
  assert.match(runs, /LIMIT \$\{values\.length \+ 1\} OFFSET/);
  assert.match(alerts, /notificationsConfigured: false/);
  assert.match(worker, /ON CONFLICT \(source_id, alert_type, fingerprint\) DO UPDATE/);
  assert.match(worker, /status = 'RESOLVED'/);
  assert.match(worker, /REPEATED_FAILURES/);
  assert.match(worker, /HIGH_REJECTION_RATE/);
  for (const route of [sources, runs, alerts]) {
    assert.doesNotMatch(route, /payload_bytes|payload_text|payload_json|INGESTION_API_TOKEN|DATABASE_URL/);
  }
});
