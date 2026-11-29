import { DEFAULT_STALE_REGEN_MS, DEFAULT_STALE_RUNNING_MS } from "../jobs/stale";

export type EnvRecord = Record<string, string | undefined>;

export const DEFAULT_JUDGE_THRESHOLD = 70;

export function parsePositiveIntEnv(
  value: string | undefined,
  fallback: number,
  min = 1
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.floor(parsed);
}

export function parseBooleanEnv(
  value: string | undefined,
  fallback: boolean
): boolean {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return fallback;
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return false;
  }
  return fallback;
}

/**
 * Preview/placeholder fallbacks (copy source image, generate local FFmpeg still clip)
 * are allowed outside production by default, and disabled in production unless
 * explicitly opted in via `ALLOW_PREVIEW_FALLBACK=true`.
 */
export function isPreviewFallbackAllowed(env: EnvRecord = process.env): boolean {
  const explicit = env.ALLOW_PREVIEW_FALLBACK?.trim().toLowerCase();
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  return env.NODE_ENV !== "production";
}

export type PipelineConcurrencyConfig = {
  imagePhase: number;
  videoPhase: number;
  inngestGlobal: number;
  judge: number;
  ffmpegConcurrency: number;
  ffmpegThreads: number;
  ffmpegTimeoutMs: number;
};

export function getPipelineConcurrencyConfig(
  env: EnvRecord = process.env
): PipelineConcurrencyConfig {
  return {
    imagePhase: parsePositiveIntEnv(env.IMAGE_PHASE_CONCURRENCY, 2),
    videoPhase: parsePositiveIntEnv(env.VIDEO_PHASE_CONCURRENCY, 3),
    inngestGlobal: parsePositiveIntEnv(env.INNGEST_JOB_CONCURRENCY, 5),
    judge: parsePositiveIntEnv(env.JUDGE_CONCURRENCY, 2),
    ffmpegConcurrency: parsePositiveIntEnv(env.FFMPEG_CONCURRENCY, 2),
    ffmpegThreads: parsePositiveIntEnv(env.FFMPEG_THREADS, 2),
    ffmpegTimeoutMs: parsePositiveIntEnv(env.FFMPEG_TIMEOUT_MS, 180_000, 1000),
  };
}

export type VideoPollingConfig = {
  attempts: number;
  intervalMs: number;
  intervalSeconds: number;
};

export function getVideoPollingConfig(env: EnvRecord = process.env): VideoPollingConfig {
  const attempts = parsePositiveIntEnv(env.KLING_POLL_ATTEMPTS, 120);
  const intervalMs = parsePositiveIntEnv(env.KLING_POLL_INTERVAL_MS, 5000, 100);
  const intervalSeconds = Math.max(5, Math.round(intervalMs / 1000));
  return { attempts, intervalMs, intervalSeconds };
}

export function getJobStaleThresholds(env: EnvRecord = process.env): {
  runningMs: number;
  regenMs: number;
} {
  return {
    runningMs: parsePositiveIntEnv(env.JOB_STALE_RUNNING_MS, DEFAULT_STALE_RUNNING_MS, 1000),
    regenMs: parsePositiveIntEnv(env.JOB_STALE_REGEN_MS, DEFAULT_STALE_REGEN_MS, 1000),
  };
}

export function getJudgeThreshold(env: EnvRecord = process.env): number {
  return parsePositiveIntEnv(env.JUDGE_THRESHOLD, DEFAULT_JUDGE_THRESHOLD);
}
