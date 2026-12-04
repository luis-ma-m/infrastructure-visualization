/**
 * Process a bounded number of queue batches in one worker invocation.
 * A completed job may enqueue dependent work (for example CAPTURE -> NORMALIZE),
 * which becomes claimable in the next batch without waiting for another cron run.
 */
export async function drainQueue({ claimBatch, processBatch, maxBatches }) {
  if (typeof claimBatch !== "function" || typeof processBatch !== "function") {
    throw new TypeError("claimBatch and processBatch must be functions");
  }
  if (!Number.isInteger(maxBatches) || maxBatches < 1) {
    throw new RangeError("maxBatches must be a positive integer");
  }

  let batches = 0;
  let jobsProcessed = 0;
  while (batches < maxBatches) {
    const claimed = (await claimBatch()).filter(Boolean);
    if (claimed.length === 0) break;
    await processBatch(claimed);
    batches += 1;
    jobsProcessed += claimed.length;
  }

  return { batches, jobsProcessed };
}
