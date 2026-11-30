// Canonical Job Store: hosts all job construction and state-machine transitions once,
// delegating pure persistence to Cloudflare D1 (production) or local JSON (offline dev/tests).
import { randomUUID } from "node:crypto";
import { isD1Configured } from "../cloudflare/config";
import { getJobStaleThresholds } from "../config/env";
import { getInteriorStylePrompt } from "../prompts/interiorStyles";
import { DEFAULT_WORKFLOW_CONFIG } from "./config";
import { hasActiveFrameRegeneration, isJobRunningStale, isTimestampStale } from "./stale";
import { d1JobRepository } from "./store.d1";
import { localJobRepository } from "./store.local";
import type {
  ClaimExecutionOptions,
  ClaimResult,
  JobAsset,
  JobPatch,
  JobRepository,
  StepKind,
  StepStatus,
  VideoJob,
} from "./types";

export type { ClaimExecutionOptions, ClaimResult, JobPatch, JobRepository } from "./types";

export function computeOutputDimensions(
  aspectRatio: string,
  resolution: string
): { outputWidth: number; outputHeight: number } {
  const px = resolution === "4k" ? 2160 : resolution === "720p" ? 720 : 1080;
  if (aspectRatio === "16:9") return { outputWidth: Math.round((px * 16) / 9), outputHeight: px };
  if (aspectRatio === "1:1") return { outputWidth: px, outputHeight: px };
  if (aspectRatio === "4:3") return { outputWidth: Math.round((px * 4) / 3), outputHeight: px };
  if (aspectRatio === "3:4") return { outputWidth: px, outputHeight: Math.round((px * 4) / 3) };
  return { outputWidth: px, outputHeight: Math.round((px * 16) / 9) };
}

export function createJobStore(resolveRepo: () => JobRepository) {
  async function ensureJobDirs(jobId: string): Promise<string> {
    return resolveRepo().ensureJobDirs(jobId);
  }

  async function getJob(jobId: string): Promise<VideoJob | null> {
    return resolveRepo().getJob(jobId);
  }

  async function mutateJob(
    jobId: string,
    updater: (current: VideoJob) => JobPatch | null
  ): Promise<VideoJob | null> {
    return resolveRepo().mutateJob(jobId, updater);
  }

  async function buildJobAsset(
    filePath: string,
    name: string,
    type: string,
    size?: number
  ): Promise<JobAsset> {
    return resolveRepo().buildJobAsset(filePath, name, type, size);
  }

  async function getJobsByUser(userId: string): Promise<VideoJob[]> {
    return resolveRepo().getJobsByUser(userId);
  }

  async function createJob(
    files: JobAsset[],
    id: string = randomUUID(),
    styleId = DEFAULT_WORKFLOW_CONFIG.styleId,
    aspectRatio = DEFAULT_WORKFLOW_CONFIG.aspectRatio,
    resolution = DEFAULT_WORKFLOW_CONFIG.resolution,
    userEditRequests?: string[],
    userId?: string
  ): Promise<VideoJob> {
    const rootDir = await ensureJobDirs(id);
    const now = new Date().toISOString();
    const style = getInteriorStylePrompt(styleId);
    const { outputWidth, outputHeight } = computeOutputDimensions(aspectRatio, resolution);
    const normalizedEditRequests = userEditRequests
      ? files.map((_, i) => (userEditRequests[i] ?? "").trim())
      : undefined;
    const hasAnyEdit = normalizedEditRequests?.some((r) => r.length > 0);

    const job: VideoJob = {
      id,
      ...(userId ? { userId } : {}),
      rootDir,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      sourceImages: files,
      generatedFrames: [],
      ...(hasAnyEdit ? { userEditRequests: normalizedEditRequests } : {}),
      generatedClips: [],
      config: {
        ...DEFAULT_WORKFLOW_CONFIG,
        styleId: style.id,
        style: style.name,
        aspectRatio,
        resolution,
        outputWidth,
        outputHeight,
      },
      steps: [
        ...files.map((file, index) => ({
          id: `prompt-${index}`,
          kind: "prompt" as const,
          index,
          label: `Generating prompt ${index + 1}: ${file.name}`,
          status: "queued" as const,
        })),
        ...files.map((file, index) => ({
          id: `image-${index}`,
          kind: "image" as const,
          index,
          label: `Nano Banana frame ${index + 1}: ${file.name}`,
          status: "queued" as const,
        })),
        ...files.map((file, index) => ({
          id: `video-${index}`,
          kind: "video" as const,
          index,
          label: `Kling clip ${index + 1}: ${file.name}`,
          status: "queued" as const,
        })),
        ...(files.length > 1
          ? [
              {
                id: "render-0",
                kind: "render" as const,
                index: 0,
                label: "FFmpeg final timeline",
                status: "queued" as const,
              },
            ]
          : []),
      ],
    };

    await resolveRepo().insertJob(job);
    return job;
  }

  async function claimJobExecution(
    jobId: string,
    options: ClaimExecutionOptions
  ): Promise<ClaimResult> {
    const thresholds = getJobStaleThresholds();
    const staleAfterMs = options.staleAfterMs ?? thresholds.runningMs;
    const regenStaleMs = thresholds.regenMs;
    let rejectionReason: string | undefined;

    const updated = await mutateJob(jobId, (current) => {
      rejectionReason = undefined;
      const statusAllowed = options.allowedStatuses.includes(current.status);
      const staleReclaim =
        Boolean(options.allowStaleRunning) && isJobRunningStale(current, staleAfterMs);

      if (!statusAllowed && !staleReclaim) {
        if (current.status === "running") {
          rejectionReason = "Job is already running";
        } else if (current.status === "complete") {
          rejectionReason = "Job is already complete";
        } else if (current.status === "awaiting_review") {
          rejectionReason = "Job is awaiting review — use POST /approve to proceed to video";
        } else {
          rejectionReason = `Job cannot be started from status "${current.status}"`;
        }
        return null;
      }

      if (options.requireNoActiveFrameRegen && hasActiveFrameRegeneration(current, regenStaleMs)) {
        rejectionReason = "Some frames are still regenerating — wait for them to finish";
        return null;
      }

      return {
        status: "running",
        error: undefined,
      };
    });

    if (!updated) {
      return { claimed: false, job: null, reason: "Job not found" };
    }
    if (rejectionReason) {
      return { claimed: false, job: updated, reason: rejectionReason };
    }
    return { claimed: true, job: updated };
  }

  async function claimFrameRegeneration(
    jobId: string,
    frameIndex: number,
    appendText: string,
    options?: { staleAfterMs?: number }
  ): Promise<ClaimResult> {
    const staleAfterMs = options?.staleAfterMs ?? getJobStaleThresholds().regenMs;
    let rejectionReason: string | undefined;

    const updated = await mutateJob(jobId, (current) => {
      rejectionReason = undefined;
      if (current.status !== "awaiting_review") {
        rejectionReason = "Job is not in review state";
        return null;
      }

      const imageStep = current.steps.find((s) => s.kind === "image" && s.index === frameIndex);
      if (imageStep?.status === "running" && !isTimestampStale(imageStep.updatedAt, staleAfterMs)) {
        rejectionReason = "Frame is already regenerating";
        return null;
      }

      const now = new Date().toISOString();
      const existingPrompts = current.framePrompts ?? [];
      const basePrompt = existingPrompts[frameIndex] ?? "";
      const trimmedAppend = appendText.trim();
      const newPrompt = trimmedAppend ? `${basePrompt}\n\n${trimmedAppend}` : basePrompt;
      const updatedPrompts = [...existingPrompts];
      updatedPrompts[frameIndex] = newPrompt;

      const judgements = [...(current.frameJudgements ?? [])];
      while (judgements.length < current.generatedFrames.length) judgements.push(null);
      const priorVerdict = current.frameJudgements?.[frameIndex] ?? null;
      judgements[frameIndex] = null;

      const steps = current.steps.map((step) =>
        step.kind === "image" && step.index === frameIndex
          ? { ...step, status: "running" as const, updatedAt: now }
          : step
      );

      const reviewDecisions = [
        ...(current.reviewDecisions ?? []),
        {
          frameIndex,
          decision: "regenerated" as const,
          score: priorVerdict?.consistencyScore ?? null,
          passed: priorVerdict?.passed ?? null,
          at: now,
          appendText: trimmedAppend,
        },
      ];

      return {
        framePrompts: updatedPrompts,
        frameJudgements: judgements,
        reviewDecisions,
        steps,
        error: undefined,
      };
    });

    if (!updated) {
      return { claimed: false, job: null, reason: "Job not found" };
    }
    if (rejectionReason) {
      return { claimed: false, job: updated, reason: rejectionReason };
    }
    return { claimed: true, job: updated };
  }

  async function updateJobStep(
    jobId: string,
    kind: StepKind,
    index: number,
    status: StepStatus,
    outputPath?: string
  ): Promise<void> {
    const result = await mutateJob(jobId, (job) => {
      const now = new Date().toISOString();
      return {
        steps: job.steps.map((step) =>
          step.kind === kind && step.index === index
            ? { ...step, status, ...(outputPath !== undefined ? { outputPath } : {}), updatedAt: now }
            : step
        ),
      };
    });
    if (!result) throw new Error(`Job ${jobId} was not found`);
  }

  async function failJobStep(
    jobId: string,
    kind: StepKind,
    index: number,
    errorMessage?: string
  ): Promise<void> {
    await mutateJob(jobId, (job) => {
      const now = new Date().toISOString();
      return {
        ...(errorMessage !== undefined ? { error: errorMessage } : {}),
        steps: job.steps.map((step) =>
          step.kind === kind && step.index === index
            ? { ...step, status: "failed" as const, updatedAt: now }
            : step
        ),
      };
    });
  }

  return {
    ensureJobDirs,
    createJob,
    getJob,
    mutateJob,
    claimJobExecution,
    claimFrameRegeneration,
    updateJobStep,
    failJobStep,
    buildJobAsset,
    getJobsByUser,
  };
}

const defaultStore = createJobStore(() =>
  isD1Configured() ? d1JobRepository : localJobRepository
);

export const ensureJobDirs = defaultStore.ensureJobDirs;
export const createJob = defaultStore.createJob;
export const getJob = defaultStore.getJob;
export const mutateJob = defaultStore.mutateJob;
export const claimJobExecution = defaultStore.claimJobExecution;
export const claimFrameRegeneration = defaultStore.claimFrameRegeneration;
export const updateJobStep = defaultStore.updateJobStep;
export const failJobStep = defaultStore.failJobStep;
export const buildJobAsset = defaultStore.buildJobAsset;
export const getJobsByUser = defaultStore.getJobsByUser;
