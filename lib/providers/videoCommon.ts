import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getVideoPollingConfig, isPreviewFallbackAllowed } from "../config/env";
import {
  DEFAULT_RETRYABLE_STATUSES,
  fetchWithRetry,
  isTransientFetchError,
} from "../http/fetchWithRetry";
import { formatErrorMessage } from "../observability/errors";
import { createPlaceholderClip } from "../video/ffmpeg";

export type UnknownJson = Record<string, unknown>;

export type VideoClipInput = {
  jobId: string;
  firstFramePath: string;
  lastFramePath: string;
  prompt: string;
  aspectRatio: string;
  clipSeconds: number;
  resolution?: string;
  outputPath: string;
};

export type ProviderSubmissionResult =
  | { kind: "placeholder"; outputPath: string }
  | { kind: "remote"; taskId: string };

export type VideoTaskStatus =
  | { status: "processing" }
  | { status: "succeed"; videoUrl: string }
  | { status: "failed"; error: string };

export type PollAsyncTaskOptions = {
  attempts?: number;
  intervalMs?: number;
  maxConsecutiveErrors?: number;
  sleepImpl?: (ms: number) => Promise<void>;
};

export class ProviderHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ProviderHttpError";
    this.status = status;
  }
}

export function isRetryableHttpStatus(status: number): boolean {
  return (DEFAULT_RETRYABLE_STATUSES as readonly number[]).includes(status);
}

export function getNested(payload: UnknownJson, keyPath: string): unknown {
  return keyPath.split(".").reduce<unknown>((current, key) => {
    if (!current || typeof current !== "object") {
      return undefined;
    }
    return (current as UnknownJson)[key];
  }, payload);
}

export function findString(payload: UnknownJson, paths: readonly string[]): string | undefined {
  for (const keyPath of paths) {
    const value = getNested(payload, keyPath);
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

export async function createPlaceholderClipOrThrow(
  input: Pick<VideoClipInput, "lastFramePath" | "outputPath" | "clipSeconds">,
  productionErrorMessage: string
): Promise<{ kind: "placeholder"; outputPath: string }> {
  if (!isPreviewFallbackAllowed()) {
    throw new Error(productionErrorMessage);
  }
  const outputPath = await createPlaceholderClip({
    imagePath: input.lastFramePath,
    outputPath: input.outputPath,
    durationSeconds: input.clipSeconds,
  });
  return { kind: "placeholder", outputPath };
}

/**
 * Shared polling loop for all async video providers (Novart, Kling image2video, Kling Skill).
 * Tolerates transient HTTP/network failures up to `maxConsecutiveErrors` while failing fast
 * on terminal provider failures or non-retryable HTTP status codes.
 */
export async function pollAsyncVideoTask(
  label: string,
  taskId: string,
  checkOnce: () => Promise<VideoTaskStatus>,
  options: PollAsyncTaskOptions = {}
): Promise<string> {
  const defaults = getVideoPollingConfig();
  const attempts = options.attempts ?? defaults.attempts;
  const intervalMs = options.intervalMs ?? defaults.intervalMs;
  const maxConsecutiveErrors = options.maxConsecutiveErrors ?? 8;
  const sleepFn =
    options.sleepImpl ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  let consecutiveErrors = 0;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let check: VideoTaskStatus | null = null;
    try {
      check = await checkOnce();
      consecutiveErrors = 0;
    } catch (error) {
      const isRetryable =
        error instanceof ProviderHttpError
          ? isRetryableHttpStatus(error.status)
          : isTransientFetchError(error);

      if (isRetryable) {
        consecutiveErrors += 1;
        console.warn(
          `[${label}] task ${taskId} transient error (${consecutiveErrors}/${maxConsecutiveErrors}): ${formatErrorMessage(error)}`
        );
        if (consecutiveErrors >= maxConsecutiveErrors) {
          throw error;
        }
      } else {
        throw error;
      }
    }

    if (check) {
      if (check.status === "failed") {
        throw new Error(check.error);
      }
      if (check.status === "succeed") {
        return check.videoUrl;
      }
    }

    if (attempt < attempts - 1) {
      await sleepFn(intervalMs);
    }
  }

  throw new Error(`${label} task ${taskId} timed out after ${attempts} polls`);
}

export async function downloadRemoteVideo(
  videoUrl: string,
  outputPath: string,
  options: { headers?: Record<string, string>; label?: string } = {}
): Promise<string> {
  await mkdir(path.dirname(outputPath), { recursive: true });
  const label = options.label ?? "video:download";
  const videoResponse = await fetchWithRetry(
    videoUrl,
    { headers: options.headers ?? {} },
    {
      timeoutMs: 90_000,
      maxAttempts: 3,
      baseDelayMs: 2000,
      label,
    }
  );
  if (!videoResponse.ok) {
    throw new Error(`${label} failed (${videoResponse.status}): ${videoUrl}`);
  }

  await writeFile(outputPath, Buffer.from(await videoResponse.arrayBuffer()));
  return outputPath;
}
