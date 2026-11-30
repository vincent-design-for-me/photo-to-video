import { mkdir } from "node:fs/promises";
import path from "node:path";
import { isR2Configured } from "../cloudflare/config";
import { parseBooleanEnv } from "../config/env";
import { fetchWithRetry } from "../http/fetchWithRetry";
import { getStorageObjectKeyForWorkflowFile } from "../jobs/publicAsset";
import { getSignedUrl } from "../jobs/storage";
import {
  ProviderHttpError,
  createPlaceholderClipOrThrow,
  downloadRemoteVideo,
  findString,
  pollAsyncVideoTask,
  type ProviderSubmissionResult,
  type UnknownJson,
  type VideoClipInput,
  type VideoTaskStatus,
} from "./videoCommon";

type SkillTemplateValues = {
  effectScene: string;
  model?: string;
  resolution?: string;
  nativeAudio?: boolean;
  audioSync?: boolean;
  firstFrameUrl: string;
  lastFrameUrl: string;
  prompt: string;
  clipSeconds: number;
  aspectRatio: string;
};

type AuthProvider = string | (() => string | undefined);

export type KlingSkillSubmission = ProviderSubmissionResult;
export type KlingSkillStatusCheck = VideoTaskStatus;

const SKILL_VIDEO_URL_PATHS = [
  "video_url",
  "url",
  "output.video_url",
  "output.url",
  "result.video_url",
  "result.url",
  "data.video_url",
  "data.url",
  "data.output.video_url",
  "data.output.url",
  "data.result.video_url",
  "data.result.url",
] as const;

function resolveAuth(authorization?: AuthProvider): string | undefined {
  return typeof authorization === "function" ? authorization() : authorization;
}

export async function submitKlingSkillTask(
  input: VideoClipInput,
  authorization?: AuthProvider
): Promise<KlingSkillSubmission> {
  await mkdir(path.dirname(input.outputPath), { recursive: true });

  const initialAuth = resolveAuth(authorization);
  if (!initialAuth || !process.env.KLING_API_BASE_URL) {
    return createPlaceholderClipOrThrow(
      input,
      "Kling Skill credentials or KLING_API_BASE_URL are not configured in production."
    );
  }

  const firstFrameUrl = await resolvePublicFrameUrl(input.firstFramePath, input.jobId);
  const lastFrameUrl = await resolvePublicFrameUrl(input.lastFramePath, input.jobId);
  const effectScene = process.env.KLING_SKILL_EFFECT_SCENE ?? process.env.KLING_SKILL_ID ?? "";
  if (!effectScene && !process.env.KLING_SKILL_REQUEST_TEMPLATE) {
    throw new Error("Kling Skill mode needs KLING_SKILL_EFFECT_SCENE or KLING_SKILL_REQUEST_TEMPLATE.");
  }

  const baseUrl = process.env.KLING_API_BASE_URL.replace(/\/$/, "");
  const createUrl = buildUrl(baseUrl, process.env.KLING_SKILL_CREATE_PATH ?? "/v1/videos/effects");
  const templateValues: SkillTemplateValues = {
    effectScene,
    model: process.env.KLING_MODEL ?? "video-3.0-omni",
    resolution: process.env.KLING_RESOLUTION ?? "1080p",
    nativeAudio: parseBooleanEnv(process.env.KLING_NATIVE_AUDIO, true),
    audioSync: parseBooleanEnv(process.env.KLING_AUDIO_SYNC, true),
    firstFrameUrl,
    lastFrameUrl,
    prompt: input.prompt,
    clipSeconds: input.clipSeconds,
    aspectRatio: input.aspectRatio,
  };
  const requestBody = process.env.KLING_SKILL_REQUEST_TEMPLATE
    ? fillKlingSkillTemplate(process.env.KLING_SKILL_REQUEST_TEMPLATE, templateValues)
    : buildKlingSkillRequestBody(templateValues);

  const createResponse = await fetchWithRetry(
    createUrl,
    {
      method: "POST",
      headers: {
        Authorization: resolveAuth(authorization) ?? initialAuth,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
    },
    {
      timeoutMs: 120_000,
      maxAttempts: 3,
      baseDelayMs: 3000,
      label: "klingSkill:create",
    }
  );

  if (!createResponse.ok) {
    throw new Error(
      `Kling Skill task creation failed (${createResponse.status}): ${(await createResponse.text()).slice(0, 500)}`
    );
  }

  const created = (await createResponse.json()) as UnknownJson;
  const taskId = findString(created, ["task_id", "id", "data.task_id", "data.id"]);
  if (!taskId) {
    throw new Error("Kling Skill did not return a task id");
  }

  return { kind: "remote", taskId };
}

export async function checkKlingSkillTaskOnce(
  taskId: string,
  authorization?: AuthProvider,
  options: { maxAttempts?: number } = {}
): Promise<KlingSkillStatusCheck> {
  const baseUrl = process.env.KLING_API_BASE_URL?.replace(/\/$/, "");
  const authHeader = resolveAuth(authorization);
  if (!baseUrl || !authHeader) {
    throw new Error("Kling Skill authorization or KLING_API_BASE_URL is unavailable");
  }

  const statusPath = process.env.KLING_SKILL_STATUS_PATH ?? "/v1/videos/{task_id}";
  const response = await fetchWithRetry(
    buildUrl(baseUrl, statusPath.replace("{task_id}", encodeURIComponent(taskId))),
    {
      headers: { Authorization: authHeader },
    },
    {
      timeoutMs: 30_000,
      maxAttempts: options.maxAttempts ?? 2,
      baseDelayMs: 1000,
      label: "klingSkill:pollOnce",
    }
  );

  if (!response.ok) {
    const body = (await response.text()).slice(0, 400);
    throw new ProviderHttpError(
      `Kling Skill status failed (${response.status}): ${body}`,
      response.status
    );
  }

  const payload = (await response.json()) as UnknownJson;
  const status = findString(payload, ["status", "data.status"]);
  if (status === "failed") {
    return {
      status: "failed",
      error:
        findString(payload, ["error", "message", "data.error", "data.message"]) ??
        "Kling Skill task failed",
    };
  }

  const videoUrl = findString(payload, SKILL_VIDEO_URL_PATHS);
  if (videoUrl) {
    return { status: "succeed", videoUrl };
  }
  return { status: "processing" };
}

export async function generateKlingSkillClip(
  input: VideoClipInput,
  authorization?: AuthProvider
): Promise<string> {
  const submission = await submitKlingSkillTask(input, authorization);
  if (submission.kind === "placeholder") {
    return submission.outputPath;
  }

  const videoUrl = await pollAsyncVideoTask("klingSkill:poll", submission.taskId, () =>
    checkKlingSkillTaskOnce(submission.taskId, authorization, { maxAttempts: 1 })
  );
  return downloadRemoteVideo(videoUrl, input.outputPath, { label: "klingSkill:download" });
}

export function buildKlingSkillRequestBody(values: SkillTemplateValues): UnknownJson {
  return {
    effect_scene: values.effectScene,
    model: values.model,
    resolution: values.resolution,
    input: {
      image: values.firstFrameUrl,
      image_tail: values.lastFrameUrl,
    },
    prompt: values.prompt,
    duration: values.clipSeconds,
    aspect_ratio: values.aspectRatio,
    native_audio: values.nativeAudio,
    audio_sync: values.audioSync,
  };
}

export function fillKlingSkillTemplate(template: string, values: SkillTemplateValues): UnknownJson {
  const replacements: Record<string, string> = {
    effectScene: values.effectScene,
    model: values.model ?? "",
    resolution: values.resolution ?? "",
    nativeAudio: String(values.nativeAudio ?? true),
    audioSync: String(values.audioSync ?? true),
    firstFrameUrl: values.firstFrameUrl,
    lastFrameUrl: values.lastFrameUrl,
    prompt: values.prompt,
    clipSeconds: String(values.clipSeconds),
    aspectRatio: values.aspectRatio,
  };

  const filled = Object.entries(replacements).reduce(
    (body, [key, value]) =>
      body.replaceAll(`{{${key}}}`, value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')),
    template
  );
  return JSON.parse(filled) as UnknownJson;
}

async function resolvePublicFrameUrl(filePath: string, jobId: string): Promise<string> {
  if (isR2Configured()) {
    const key = getStorageObjectKeyForWorkflowFile(jobId, filePath);
    if (key) {
      return getSignedUrl(key);
    }
  }

  if (process.env.PUBLIC_ASSET_BASE_URL) {
    const base = process.env.PUBLIC_ASSET_BASE_URL.replace(/\/$/, "");
    return `${base}/api/jobs/${jobId}/assets/${path.basename(filePath)}`;
  }

  throw new Error(
    "Kling Skill needs public frame URLs. Set PUBLIC_ASSET_BASE_URL to your app's public base URL (e.g. https://your-tunnel.ngrok.io)."
  );
}

function buildUrl(baseUrl: string, pathOrUrl: string): string {
  if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
    return pathOrUrl;
  }
  return `${baseUrl}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}
