import path from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { runWithConcurrency } from "../async/concurrency";
import { isR2Configured } from "../cloudflare/config";
import { getPipelineConcurrencyConfig } from "../config/env";
import { fileExists } from "../media/files";
import { formatErrorMessage } from "../observability/errors";
import {
  FULL_STRUCTURE_LOCK_PREAMBLE,
  SHELL_LOCK_PREAMBLE,
  buildImagePromptForStyle,
  getInteriorStylePrompt,
} from "../prompts/interiorStyles";
import {
  downloadKlingVideo,
  generateKlingClip,
  submitKlingClipTask,
  type KlingProviderKind,
} from "../providers/kling";
import { generateInteriorFrame, generateNanoBananaPromptForImage } from "../providers/nanoBanana";
import { renderFinalVideo } from "../video/ffmpeg";
import { DEFAULT_WORKFLOW_CONFIG } from "./config";
import { setFrameJudgement } from "./judgements";
import { judgeAllFrames, judgeFrameAndStore } from "./judging";
import { downloadFromStorage, storageKey, uploadToStorage } from "./storage";
import { getJob, mutateJob, updateJobStep } from "./store";
import type { VideoJob } from "./types";

export function buildNanoBananaPrompt(styleIdOrPrompt: string): string {
  return getInteriorStylePrompt(styleIdOrPrompt).imagePrompt;
}

export function buildKlingMotionPrompt(motion: string): string {
  return `transform from image one to image two with dramatic sound effect when the scene changes with Morph Transition. ${motion}`;
}

export function areAllFramesComplete(job: Pick<VideoJob, "sourceImages" | "steps" | "generatedFrames">): boolean {
  return (
    job.sourceImages.length > 0 &&
    job.sourceImages.every((_, index) => {
      const step = job.steps.find((s) => s.kind === "image" && s.index === index);
      return step?.status === "complete" && Boolean(job.generatedFrames?.[index]);
    })
  );
}

// ── Internal workspace, storage & checkpoint primitives ──────────────────────

async function withJobWorkDir<T>(
  job: Pick<VideoJob, "id" | "rootDir">,
  tag: string,
  fn: (workDir: string) => Promise<T>
): Promise<T> {
  const r2 = isR2Configured();
  const workDir = r2 ? path.join("/tmp", `${job.id}-${tag}-${randomUUID().slice(0, 8)}`) : job.rootDir;
  try {
    return await fn(workDir);
  } finally {
    if (r2) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function resolveLocalSourceImage(
  job: VideoJob,
  index: number,
  workDir: string
): Promise<string> {
  const image = job.sourceImages[index];
  if (!image) throw new Error(`Missing source image at index ${index}`);
  if (!isR2Configured()) return image.path;

  const localPath = path.join(workDir, "source", path.basename(image.path));
  if (!(await fileExists(localPath))) {
    await mkdir(path.dirname(localPath), { recursive: true });
    await downloadFromStorage(image.path, localPath);
  }
  return localPath;
}

async function resolveLocalGeneratedFrame(
  job: VideoJob,
  index: number,
  workDir: string
): Promise<string> {
  const frameKeyOrPath = job.generatedFrames[index];
  if (!frameKeyOrPath) throw new Error(`Missing generated frame at index ${index}`);
  if (!isR2Configured()) return frameKeyOrPath;

  const localPath = path.join(workDir, "generated", `frame-${index + 1}.png`);
  if (!(await fileExists(localPath))) {
    await mkdir(path.dirname(localPath), { recursive: true });
    await downloadFromStorage(frameKeyOrPath, localPath);
  }
  return localPath;
}

async function persistArtifact(
  jobId: string,
  localPath: string,
  subpath: string,
  contentType: string
): Promise<string> {
  if (!isR2Configured()) return localPath;
  const key = storageKey(jobId, subpath);
  await uploadToStorage(key, localPath, contentType);
  return key;
}

async function isFrameCheckpointReusable(job: VideoJob, index: number): Promise<boolean> {
  const step = job.steps.find((s) => s.kind === "image" && s.index === index);
  const storedPath = job.generatedFrames?.[index];
  if (step?.status !== "complete" || !storedPath) return false;
  return isR2Configured() ? true : fileExists(storedPath);
}

async function isClipCheckpointReusable(job: VideoJob, index: number): Promise<boolean> {
  const step = job.steps.find((s) => s.kind === "video" && s.index === index);
  const storedPath = job.generatedClips?.[index];
  if (step?.status !== "complete" || !storedPath) return false;
  return isR2Configured() ? true : fileExists(storedPath);
}

async function recordGeneratedFrame(
  jobId: string,
  index: number,
  storedFramePath: string,
  clearError = false
): Promise<void> {
  await mutateJob(jobId, (current) => {
    const now = new Date().toISOString();
    const nextFrames = [...current.generatedFrames];
    while (nextFrames.length < current.sourceImages.length) nextFrames.push("");
    nextFrames[index] = storedFramePath;
    return {
      generatedFrames: nextFrames,
      ...(clearError ? { error: undefined } : {}),
      steps: current.steps.map((s) =>
        s.kind === "image" && s.index === index
          ? { ...s, status: "complete" as const, outputPath: storedFramePath, updatedAt: now }
          : s
      ),
    };
  });
}

async function recordGeneratedClip(
  jobId: string,
  index: number,
  storedClipPath: string
): Promise<void> {
  await mutateJob(jobId, (current) => {
    const now = new Date().toISOString();
    const nextClips = [...current.generatedClips];
    while (nextClips.length < current.sourceImages.length) nextClips.push("");
    nextClips[index] = storedClipPath;
    return {
      generatedClips: nextClips,
      steps: current.steps.map((s) =>
        s.kind === "video" && s.index === index
          ? { ...s, status: "complete" as const, outputPath: storedClipPath, updatedAt: now }
          : s
      ),
    };
  });
}

async function ensureJobRunning(jobId: string): Promise<VideoJob> {
  const job = await getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} was not found`);
  if (job.status !== "running") {
    await mutateJob(jobId, () => ({ status: "running", error: undefined }));
  }
  return job;
}

/**
 * Core single-frame generation implementation shared by both `runImagePhase` (after() fallback)
 * and `processSingleImageFrame` (Inngest durable step).
 */
async function executeFrameGenerationInWorkDir(
  job: VideoJob,
  index: number,
  workDir: string
): Promise<{ storedFramePath: string; sourceLocalPath: string; skipped: boolean }> {
  const jobId = job.id;
  const sourceLocalPath = await resolveLocalSourceImage(job, index, workDir);

  if (await isFrameCheckpointReusable(job, index)) {
    return {
      storedFramePath: job.generatedFrames[index],
      sourceLocalPath,
      skipped: true,
    };
  }

  const config = job.config ?? DEFAULT_WORKFLOW_CONFIG;
  const styleId = config.styleId ?? config.style;
  let activeStep: "prompt" | "image" = "prompt";

  try {
    const promptStep = job.steps.find((s) => s.kind === "prompt" && s.index === index);
    let framePrompt = promptStep?.status === "complete" ? job.framePrompts?.[index] : undefined;

    if (!framePrompt) {
      await updateJobStep(jobId, "prompt", index, "running");
      const stylePrompt = buildImagePromptForStyle(styleId);
      const userRequest = job.userEditRequests?.[index];
      framePrompt = await generateNanoBananaPromptForImage({
        sourceImagePath: sourceLocalPath,
        stylePrompt,
        userRequest,
      });
      await mutateJob(jobId, (current) => {
        const now = new Date().toISOString();
        const nextPrompts = [...(current.framePrompts ?? [])];
        while (nextPrompts.length < current.sourceImages.length) nextPrompts.push("");
        nextPrompts[index] = framePrompt!;
        return {
          framePrompts: nextPrompts,
          steps: current.steps.map((s) =>
            s.kind === "prompt" && s.index === index
              ? { ...s, status: "complete" as const, updatedAt: now }
              : s
          ),
        };
      });
    }

    activeStep = "image";
    await updateJobStep(jobId, "image", index, "running");
    const localFramePath = path.join(workDir, "generated", `frame-${index + 1}.png`);
    await mkdir(path.dirname(localFramePath), { recursive: true });
    await generateInteriorFrame({
      jobId,
      sourceImagePath: sourceLocalPath,
      prompt: `${framePrompt}${FULL_STRUCTURE_LOCK_PREAMBLE}`,
      aspectRatio: config.aspectRatio,
      resolution: config.resolution,
      outputPath: localFramePath,
    });

    const storedFramePath = await persistArtifact(
      jobId,
      localFramePath,
      `generated/frame-${index + 1}.png`,
      "image/png"
    );
    await recordGeneratedFrame(jobId, index, storedFramePath);

    return { storedFramePath, sourceLocalPath, skipped: false };
  } catch (error) {
    await updateJobStep(jobId, activeStep, index, "failed").catch(() => {});
    throw error;
  }
}

async function renderAndCompleteVideoInWorkDir(
  job: VideoJob,
  localClipPaths: string[],
  workDir: string
): Promise<{ finalVideoPath: string }> {
  const jobId = job.id;
  const config = job.config ?? DEFAULT_WORKFLOW_CONFIG;

  let finalVideoPath: string;
  if (job.generatedClips.length === 1) {
    finalVideoPath = job.generatedClips[0];
  } else {
    await updateJobStep(jobId, "render", 0, "running");
    const localFinalPath = path.join(workDir, "final.mp4");
    await renderFinalVideo({
      clipPaths: localClipPaths,
      outputPath: localFinalPath,
      clipSeconds: config.clipSeconds,
      width: config.outputWidth,
      height: config.outputHeight,
    });

    finalVideoPath = await persistArtifact(jobId, localFinalPath, "final.mp4", "video/mp4");
    await updateJobStep(jobId, "render", 0, "complete", finalVideoPath);
  }

  const finalJob = await mutateJob(jobId, () => ({
    finalVideoPath,
    status: "complete",
    error: undefined,
  }));
  if (!finalJob) throw new Error(`Job ${jobId} disappeared during render step`);

  return { finalVideoPath };
}

// ── Phase runners (Next.js after() fallback & CLI resume) ────────────────────

export async function runImagePhase(jobId: string): Promise<void> {
  const job = await ensureJobRunning(jobId);

  await withJobWorkDir(job, "img", async (workDir) => {
    try {
      const indices = job.sourceImages.map((_, i) => i);
      const localSourcePaths = new Array<string>(job.sourceImages.length);
      const errors: Array<{ index: number; error: unknown }> = [];

      await runWithConcurrency(indices, getPipelineConcurrencyConfig().imagePhase, async (index) => {
        try {
          const result = await executeFrameGenerationInWorkDir(job, index, workDir);
          localSourcePaths[index] = result.sourceLocalPath;
          if (result.skipped && isR2Configured()) {
            await resolveLocalGeneratedFrame(job, index, workDir);
          }
        } catch (error) {
          errors.push({ index, error });
        }
      });

      if (errors.length > 0) {
        errors.sort((a, b) => a.index - b.index);
        const firstError = errors[0].error;
        throw firstError instanceof Error ? firstError : new Error(String(firstError));
      }

      const afterFrames = await mutateJob(jobId, () => ({
        status: "awaiting_review",
        error: undefined,
      }));
      if (!afterFrames) throw new Error(`Job ${jobId} disappeared during image phase`);

      await judgeAllFrames(jobId, workDir, localSourcePaths, afterFrames.frameJudgements);
    } catch (error) {
      await mutateJob(jobId, () => ({
        status: "failed",
        error: formatErrorMessage(error, "Unknown error in image phase"),
      })).catch(() => {});
      throw error;
    }
  });
}

export async function runVideoPhase(jobId: string): Promise<void> {
  const job = await ensureJobRunning(jobId);

  await withJobWorkDir(job, "vid", async (workDir) => {
    try {
      const config = job.config ?? DEFAULT_WORKFLOW_CONFIG;
      const motionPrompt = buildKlingMotionPrompt(config.motion);
      const indices = job.sourceImages.map((_, i) => i);
      const localClipPaths = new Array<string>(job.sourceImages.length);
      const errors: Array<{ index: number; error: unknown }> = [];

      await runWithConcurrency(indices, getPipelineConcurrencyConfig().videoPhase, async (index) => {
        try {
          const localClipPath = path.join(workDir, "clips", `clip-${index + 1}.mp4`);

          if (await isClipCheckpointReusable(job, index)) {
            if (isR2Configured()) {
              if (job.sourceImages.length > 1) {
                await downloadFromStorage(job.generatedClips[index], localClipPath);
              }
              localClipPaths[index] = localClipPath;
            } else {
              localClipPaths[index] = job.generatedClips[index];
            }
            return;
          }

          const sourceLocalPath = await resolveLocalSourceImage(job, index, workDir);
          const frameLocalPath = await resolveLocalGeneratedFrame(job, index, workDir);

          await updateJobStep(jobId, "video", index, "running");
          await mkdir(path.dirname(localClipPath), { recursive: true });
          await generateKlingClip({
            jobId,
            firstFramePath: sourceLocalPath,
            lastFramePath: frameLocalPath,
            prompt: motionPrompt,
            aspectRatio: config.aspectRatio,
            clipSeconds: config.clipSeconds,
            resolution: config.resolution,
            outputPath: localClipPath,
          });

          const storedClipPath = await persistArtifact(
            jobId,
            localClipPath,
            `clips/clip-${index + 1}.mp4`,
            "video/mp4"
          );
          localClipPaths[index] = localClipPath;
          await recordGeneratedClip(jobId, index, storedClipPath);
        } catch (error) {
          errors.push({ index, error });
          await updateJobStep(jobId, "video", index, "failed").catch(() => {});
        }
      });

      if (errors.length > 0) {
        errors.sort((a, b) => a.index - b.index);
        const firstError = errors[0].error;
        throw firstError instanceof Error ? firstError : new Error(String(firstError));
      }

      const latestAfterClips = await getJob(jobId);
      if (!latestAfterClips) throw new Error(`Job ${jobId} disappeared during video phase`);
      await renderAndCompleteVideoInWorkDir(latestAfterClips, localClipPaths, workDir);
    } catch (error) {
      await mutateJob(jobId, () => ({
        status: "failed",
        error: formatErrorMessage(error, "Unknown error in video phase"),
      })).catch(() => {});
      throw error;
    }
  });
}

export async function regenerateFrame(
  jobId: string,
  index: number,
  appendText: string,
  options: { alreadyClaimed?: boolean } = {}
): Promise<void> {
  const job = await getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} was not found`);

  const config = job.config ?? DEFAULT_WORKFLOW_CONFIG;
  let newPrompt = job.framePrompts?.[index] ?? "";

  if (!options.alreadyClaimed) {
    const existingPrompts = job.framePrompts ?? [];
    const basePrompt = existingPrompts[index] ?? "";
    newPrompt = appendText.trim() ? `${basePrompt}\n\n${appendText.trim()}` : basePrompt;

    await mutateJob(jobId, (current) => {
      const updatedPrompts = [...(current.framePrompts ?? [])];
      updatedPrompts[index] = newPrompt;
      return { framePrompts: updatedPrompts, error: undefined };
    });
    await updateJobStep(jobId, "image", index, "running");
    await setFrameJudgement(jobId, index, null);
  }

  await withJobWorkDir(job, `regen-${index}`, async (regenWorkDir) => {
    const localFramePath = isR2Configured()
      ? path.join(regenWorkDir, `frame-${index + 1}.png`)
      : path.join(job.rootDir, "generated", `frame-${index + 1}.png`);

    try {
      const sourceLocalPath = await resolveLocalSourceImage(job, index, regenWorkDir);
      await mkdir(path.dirname(localFramePath), { recursive: true });
      await generateInteriorFrame({
        jobId,
        sourceImagePath: sourceLocalPath,
        prompt: `${newPrompt}${SHELL_LOCK_PREAMBLE}`,
        aspectRatio: config.aspectRatio,
        resolution: config.resolution,
        outputPath: localFramePath,
      });

      const storedFramePath = await persistArtifact(
        jobId,
        localFramePath,
        `generated/frame-${index + 1}.png`,
        "image/png"
      );
      await recordGeneratedFrame(jobId, index, storedFramePath, true);
      await judgeFrameAndStore(jobId, index, sourceLocalPath, localFramePath);
    } catch (error) {
      const message = formatErrorMessage(error, "Regeneration failed");
      await mutateJob(jobId, (current) => {
        const now = new Date().toISOString();
        return {
          error: message,
          steps: current.steps.map((s) =>
            s.kind === "image" && s.index === index
              ? { ...s, status: "failed" as const, updatedAt: now }
              : s
          ),
        };
      }).catch(() => {});
      throw error;
    }
  });
}

// ── Atomic step primitives for durable queue execution (Inngest) ─────────────

export async function processSingleImageFrame(
  jobId: string,
  index: number
): Promise<{ storedFramePath: string; skipped: boolean }> {
  const job = await getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} was not found`);

  if (await isFrameCheckpointReusable(job, index)) {
    return { storedFramePath: job.generatedFrames[index], skipped: true };
  }

  return withJobWorkDir(job, `step-img-${index}`, async (workDir) => {
    const { storedFramePath, skipped } = await executeFrameGenerationInWorkDir(job, index, workDir);
    return { storedFramePath, skipped };
  });
}

export async function judgeSingleImageFrame(jobId: string, index: number): Promise<void> {
  const job = await getJob(jobId);
  if (!job || job.frameJudgements?.[index] || !job.generatedFrames?.[index]) return;

  await withJobWorkDir(job, `step-judge-${index}`, async (workDir) => {
    const sourceLocalPath = await resolveLocalSourceImage(job, index, workDir);
    const frameLocalPath = await resolveLocalGeneratedFrame(job, index, workDir);
    await judgeFrameAndStore(jobId, index, sourceLocalPath, frameLocalPath);
  });
}

export type SubmitClipStepResult =
  | { skipped: true; storedClipPath: string }
  | { skipped: false; kind: "placeholder"; storedClipPath: string }
  | { skipped: false; kind: "remote"; provider: KlingProviderKind; taskId: string };

export async function submitClipGenerationStep(
  jobId: string,
  index: number
): Promise<SubmitClipStepResult> {
  const job = await getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} was not found`);

  if (await isClipCheckpointReusable(job, index)) {
    return { skipped: true, storedClipPath: job.generatedClips[index] };
  }

  const config = job.config ?? DEFAULT_WORKFLOW_CONFIG;
  const motionPrompt = buildKlingMotionPrompt(config.motion);

  return withJobWorkDir(job, `step-clip-sub-${index}`, async (workDir) => {
    try {
      const sourceLocalPath = await resolveLocalSourceImage(job, index, workDir);
      const frameLocalPath = await resolveLocalGeneratedFrame(job, index, workDir);

      await updateJobStep(jobId, "video", index, "running");
      const localClipPath = path.join(workDir, "clips", `clip-${index + 1}.mp4`);
      await mkdir(path.dirname(localClipPath), { recursive: true });

      const submission = await submitKlingClipTask({
        jobId,
        firstFramePath: sourceLocalPath,
        lastFramePath: frameLocalPath,
        prompt: motionPrompt,
        aspectRatio: config.aspectRatio,
        clipSeconds: config.clipSeconds,
        resolution: config.resolution,
        outputPath: localClipPath,
      });

      if (submission.kind === "placeholder") {
        const storedClipPath = await persistArtifact(
          jobId,
          submission.outputPath,
          `clips/clip-${index + 1}.mp4`,
          "video/mp4"
        );
        await recordGeneratedClip(jobId, index, storedClipPath);
        return { skipped: false, kind: "placeholder", storedClipPath };
      }

      return {
        skipped: false,
        kind: "remote",
        provider: submission.provider,
        taskId: submission.taskId,
      };
    } catch (error) {
      await updateJobStep(jobId, "video", index, "failed").catch(() => {});
      throw error;
    }
  });
}

export async function finalizeClipDownloadStep(
  jobId: string,
  index: number,
  videoUrl: string
): Promise<{ storedClipPath: string }> {
  const job = await getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} was not found`);

  if (await isClipCheckpointReusable(job, index)) {
    return { storedClipPath: job.generatedClips[index] };
  }

  return withJobWorkDir(job, `step-clip-dl-${index}`, async (workDir) => {
    try {
      const localClipPath = path.join(workDir, "clips", `clip-${index + 1}.mp4`);
      await downloadKlingVideo(videoUrl, localClipPath);

      const storedClipPath = await persistArtifact(
        jobId,
        localClipPath,
        `clips/clip-${index + 1}.mp4`,
        "video/mp4"
      );
      await recordGeneratedClip(jobId, index, storedClipPath);
      return { storedClipPath };
    } catch (error) {
      await updateJobStep(jobId, "video", index, "failed").catch(() => {});
      throw error;
    }
  });
}

export async function finalizeVideoRenderStep(jobId: string): Promise<{ finalVideoPath: string }> {
  const job = await getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} was not found`);

  return withJobWorkDir(job, "step-render", async (workDir) => {
    const localClipPaths: string[] = [];
    if (job.generatedClips.length > 1) {
      for (let i = 0; i < job.generatedClips.length; i += 1) {
        const storedClip = job.generatedClips[i];
        if (!storedClip) throw new Error(`Missing generated clip at index ${i}`);
        if (isR2Configured()) {
          const localClipPath = path.join(workDir, "clips", `clip-${i + 1}.mp4`);
          await downloadFromStorage(storedClip, localClipPath);
          localClipPaths.push(localClipPath);
        } else {
          localClipPaths.push(storedClip);
        }
      }
    }

    return renderAndCompleteVideoInWorkDir(job, localClipPaths, workDir);
  });
}
