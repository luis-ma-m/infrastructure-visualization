import test from "node:test";
import assert from "node:assert/strict";
import { drainQueue } from "../workers/drain-queue.mjs";

test("drains normalization work enqueued by a capture in the same worker cycle", async () => {
  const queue = [{ id: "capture", type: "CAPTURE" }];
  const processed = [];
  const result = await drainQueue({
    maxBatches: 2,
    claimBatch: async () => queue.splice(0, 1),
    processBatch: async (jobs) => {
      for (const job of jobs) {
        processed.push(job.id);
        if (job.type === "CAPTURE") queue.push({ id: "normalize", type: "NORMALIZE" });
      }
    }
  });

  assert.deepEqual(processed, ["capture", "normalize"]);
  assert.deepEqual(result, { batches: 2, jobsProcessed: 2 });
  assert.equal(queue.length, 0);
});

test("stops immediately when the queue is empty", async () => {
  let claims = 0;
  const result = await drainQueue({
    maxBatches: 5,
    claimBatch: async () => { claims += 1; return []; },
    processBatch: async () => assert.fail("must not process an empty batch")
  });
  assert.equal(claims, 1);
  assert.deepEqual(result, { batches: 0, jobsProcessed: 0 });
});

test("respects the configured batch bound", async () => {
  let nextId = 0;
  const processed = [];
  const result = await drainQueue({
    maxBatches: 2,
    claimBatch: async () => [{ id: ++nextId }],
    processBatch: async (jobs) => processed.push(...jobs.map((job) => job.id))
  });
  assert.deepEqual(processed, [1, 2]);
  assert.deepEqual(result, { batches: 2, jobsProcessed: 2 });
});

test("rejects invalid batch limits", async () => {
  await assert.rejects(
    () => drainQueue({ claimBatch: async () => [], processBatch: async () => {}, maxBatches: 0 }),
    /positive integer/
  );
});
