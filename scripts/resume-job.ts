/**
 * Resume an interrupted job from its last persisted checkpoint using the canonical workflow engine.
 * Works with both local `.data/jobs` storage and Cloudflare D1/R2 when configured.
 * Usage: npx tsx --env-file=.env.local scripts/resume-job.ts <jobId>
 */
import { getJob } from "../lib/jobs/store";
import { areAllFramesComplete, runImagePhase, runVideoPhase } from "../lib/jobs/workflow";

const jobId = process.argv[2];
if (!jobId) {
  console.error("Usage: npx tsx --env-file=.env.local scripts/resume-job.ts <jobId>");
  process.exit(1);
}

async function main() {
  const job = await getJob(jobId);
  if (!job) {
    throw new Error(`Job ${jobId} was not found.`);
  }

  if (!areAllFramesComplete(job)) {
    console.log(`Resuming image phase for job ${jobId}…`);
    await runImagePhase(jobId);
  }

  console.log(`Resuming video phase for job ${jobId}…`);
  await runVideoPhase(jobId);

  const completed = await getJob(jobId);
  console.log(`Job complete! Final video: ${completed?.finalVideoPath ?? "(unknown)"}`);
}

main().catch((err) => {
  console.error("Resume failed:", err);
  process.exit(1);
});
