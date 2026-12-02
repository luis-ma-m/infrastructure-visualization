import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("worker requires an HTTPS origin allowlisted by the operator", async () => {
  const worker = await readFile(new URL("../workers/ingestion-worker.mjs", import.meta.url), "utf8");
  assert.match(worker, /API_ALLOWED_HOSTS/);
  assert.match(worker, /apiUrl\.protocol !== "https:"/);
  assert.match(worker, /allowedApiHosts\.has\(apiUrl\.hostname\.toLowerCase\(\)\)/);
  assert.match(worker, /redirect: "error"/);
});

test("worker claims durable jobs and leases atomically", async () => {
  const worker = await readFile(new URL("../workers/ingestion-worker.mjs", import.meta.url), "utf8");
  assert.match(worker, /FOR UPDATE OF schedule SKIP LOCKED/);
  assert.match(worker, /FOR UPDATE OF job SKIP LOCKED/);
  assert.match(worker, /ON CONFLICT \(source_id, process_type\) DO UPDATE/);
  assert.match(worker, /source_process_leases\.locked_until < now\(\)/);
  assert.match(worker, /locked_until = now\(\) \+ make_interval/);
});

test("worker uses bounded requests and persistent retry backoff with jitter", async () => {
  const worker = await readFile(new URL("../workers/ingestion-worker.mjs", import.meta.url), "utf8");
  assert.match(worker, /AbortSignal\.timeout\(timeoutMs\)/);
  assert.match(worker, /2 \*\* exponent/);
  assert.match(worker, /Math\.random\(\)/);
  assert.match(worker, /status = 'DEAD'/);
});

test("worker uses only fixed internal API paths and raw capture identifiers", async () => {
  const worker = await readFile(new URL("../workers/ingestion-worker.mjs", import.meta.url), "utf8");
  assert.match(worker, /\/api\/v1\/ingestion\/sources\//);
  assert.match(worker, /\/api\/v1\/normalization\/raw-records\//);
  assert.match(worker, /encodeURIComponent\(job\.source_id\)/);
  assert.match(worker, /encodeURIComponent\(job\.raw_record_id\)/);
  assert.doesNotMatch(worker, /process\.env\.DGT_.*ENDPOINT/);
});
