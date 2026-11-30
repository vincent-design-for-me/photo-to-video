// Orchestration for the structural-consistency judge: run judgeFrame() over the
// generated frames and persist the verdicts. Best-effort by design — a judging
// failure (LLM down, not configured) must NEVER fail or block the video job.
import path from "node:path";
import { runWithConcurrency } from "../async/concurrency";
import { getJudgeThreshold, getPipelineConcurrencyConfig } from "../config/env";
import { formatErrorMessage } from "../observability/errors";
import { judgeFrame } from "../providers/judgeFrame";
import { getJudgeLLMConfig } from "../providers/llmConfig";
import { setFrameJudgement } from "./judgements";

function frameLocalPath(rootDir: string, index: number): string {
  return path.join(rootDir, "generated", `frame-${index + 1}.png`);
}

/**
 * Judge one frame and write the verdict back. Local paths are passed in by the
 * caller because, in R2 cloud mode, a reloaded job carries storage keys (not the
 * local /tmp paths) for its source images.
 */
export async function judgeFrameAndStore(
  jobId: string,
  index: number,
  beforeLocalPath: string,
  afterLocalPath: string
): Promise<void> {
  if (!getJudgeLLMConfig()) return;
  try {
    const verdict = await judgeFrame({
      beforeImagePath: beforeLocalPath,
      afterImagePath: afterLocalPath,
      threshold: getJudgeThreshold(),
    });
    await setFrameJudgement(jobId, index, { ...verdict, judgedAt: new Date().toISOString() });
  } catch (error) {
    console.warn(`[judge] frame ${index} of job ${jobId}: ${formatErrorMessage(error)}`);
  }
}

/**
 * Judge every generated frame for a job after the image phase. Call AFTER the
 * job is set to awaiting_review so the reviewer sees frames immediately and the
 * scores stream in. `sourceLocalPaths` must be the on-disk source paths.
 */
export async function judgeAllFrames(
  jobId: string,
  rootDir: string,
  sourceLocalPaths: string[],
  existingJudgements?: readonly (unknown | null)[]
): Promise<void> {
  if (!getJudgeLLMConfig()) return; // no judge LLM configured — skip silently
  const indices = sourceLocalPaths
    .map((_, index) => index)
    .filter((index) => !existingJudgements?.[index]);

  const { judge: judgeConcurrency } = getPipelineConcurrencyConfig();
  await runWithConcurrency(indices, judgeConcurrency, async (index) => {
    await judgeFrameAndStore(jobId, index, sourceLocalPaths[index], frameLocalPath(rootDir, index));
  });
}
