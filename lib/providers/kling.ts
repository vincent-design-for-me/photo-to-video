import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fetchWithRetry } from "../http/fetchWithRetry";
import { buildKlingAuthorization } from "./klingAuth";
import { checkKlingSkillTaskOnce, generateKlingSkillClip, submitKlingSkillTask } from "./klingSkill";
import {
  checkNovartVideoTaskOnce,
  generateNovartVideoClip,
  getNovartDownloadHeaders,
  submitNovartVideoTask,
} from "./novartVideo";
import {
  ProviderHttpError,
  createPlaceholderClipOrThrow,
  downloadRemoteVideo,
  pollAsyncVideoTask,
  type PollAsyncTaskOptions,
  type VideoClipInput,
  type VideoTaskStatus,
} from "./videoCommon";

export type GenerateKlingClipInput = VideoClipInput;
export type KlingProviderKind = "image2video" | "skill" | "novart";

export type KlingSubmissionResult =
  | { kind: "placeholder"; outputPath: string }
  | { kind: "remote"; provider: KlingProviderKind; taskId: string };

export type KlingPollStepResult = VideoTaskStatus;

function getConfiguredProvider(): KlingProviderKind {
  const provider = process.env.KLING_PROVIDER ?? "image2video";
  if (provider === "novart" || provider === "skill") return provider;
  return "image2video";
}

function getFreshKlingAuthorization(): string | undefined {
  return buildKlingAuthorization({
    apiKey: process.env.KLING_API_KEY,
    accessKey: process.env.KLING_ACCESS_KEY,
    secretKey: process.env.KLING_SECRET_KEY,
  });
}

function resolveAuthorization(
  authorization: string | (() => string | undefined)
): string {
  const authHeader = typeof authorization === "function" ? authorization() : authorization;
  if (!authHeader) {
    throw new Error("Kling authorization became unavailable during polling");
  }
  return authHeader;
}

async function checkImage2VideoStatusOnce(
  baseUrl: string,
  taskId: string,
  authorization: string | (() => string | undefined),
  options: { fetchImpl?: typeof fetch; maxAttempts?: number } = {}
): Promise<KlingPollStepResult> {
  const authHeader = resolveAuthorization(authorization);
  const response = await fetchWithRetry(
    `${baseUrl}/v1/videos/image2video/${encodeURIComponent(taskId)}`,
    {
      headers: { Authorization: authHeader },
    },
    {
      timeoutMs: 30_000,
      maxAttempts: options.maxAttempts ?? 2,
      baseDelayMs: 1000,
      fetchImpl: options.fetchImpl,
      label: "kling:pollOnce",
    }
  );

  if (!response.ok) {
    const body = (await response.text()).slice(0, 400);
    throw new ProviderHttpError(`Kling status failed (${response.status}): ${body}`, response.status);
  }

  const payload = (await response.json()) as {
    data?: {
      task_status?: string;
      task_status_msg?: string;
      task_result?: { videos?: Array<{ url?: string }> };
    };
    status?: string;
    video_url?: string;
    error?: string;
  };

  const status = payload.data?.task_status ?? payload.status;
  if (status === "failed") {
    return {
      status: "failed",
      error: payload.data?.task_status_msg ?? payload.error ?? "Kling task failed",
    };
  }

  const videoUrl = payload.data?.task_result?.videos?.[0]?.url ?? payload.video_url;
  if (videoUrl) {
    return { status: "succeed", videoUrl };
  }

  return { status: "processing" };
}

/**
 * Submit a Kling clip generation task without blocking to poll.
 * Used by durable Inngest steps so polling sleeps consume zero serverless compute time.
 */
export async function submitKlingClipTask(
  input: GenerateKlingClipInput
): Promise<KlingSubmissionResult> {
  await mkdir(path.dirname(input.outputPath), { recursive: true });

  const provider = getConfiguredProvider();
  if (provider === "novart") {
    const novartSub = await submitNovartVideoTask(input);
    return novartSub.kind === "placeholder"
      ? novartSub
      : { kind: "remote", provider: "novart", taskId: novartSub.taskId };
  }

  const initialAuth = getFreshKlingAuthorization();
  if (!initialAuth || !process.env.KLING_API_BASE_URL) {
    return createPlaceholderClipOrThrow(
      input,
      "Kling credentials or KLING_API_BASE_URL are not configured in production."
    );
  }

  if (provider === "skill") {
    const skillSub = await submitKlingSkillTask(input, getFreshKlingAuthorization);
    return skillSub.kind === "placeholder"
      ? skillSub
      : { kind: "remote", provider: "skill", taskId: skillSub.taskId };
  }

  const [imageBase64, imageTailBase64] = await Promise.all([
    readFile(input.firstFramePath).then((b) => b.toString("base64")),
    readFile(input.lastFramePath).then((b) => b.toString("base64")),
  ]);
  const baseUrl = process.env.KLING_API_BASE_URL.replace(/\/$/, "");

  const createResponse = await fetchWithRetry(
    `${baseUrl}/v1/videos/image2video`,
    {
      method: "POST",
      headers: {
        Authorization: getFreshKlingAuthorization() ?? initialAuth,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model_name: process.env.KLING_MODEL ?? "kling-v3",
        prompt: input.prompt,
        duration: String(process.env.KLING_DURATION_SECONDS ?? input.clipSeconds),
        aspect_ratio: input.aspectRatio,
        mode: process.env.KLING_MODE ?? "pro",
        sound: process.env.KLING_SOUND ?? "on",
        image: imageBase64,
        image_tail: imageTailBase64,
        negative_prompt:
          "jitter, flicker, warped furniture, distorted architecture, people, logos, text, melting objects",
      }),
    },
    {
      timeoutMs: 120_000,
      maxAttempts: 3,
      baseDelayMs: 3000,
      label: "kling:create",
    }
  );

  if (!createResponse.ok) {
    throw new Error(
      `Kling task creation failed (${createResponse.status}): ${(await createResponse.text()).slice(0, 500)}`
    );
  }

  const created = (await createResponse.json()) as {
    data?: { task_id?: string };
    task_id?: string;
    id?: string;
  };
  const taskId = created.data?.task_id ?? created.task_id ?? created.id;
  if (!taskId) {
    throw new Error("Kling did not return a task id");
  }

  return { kind: "remote", provider: "image2video", taskId };
}

/**
 * Single non-blocking status check for a previously submitted video task.
 */
export async function checkKlingClipTaskOnce(
  provider: KlingProviderKind,
  taskId: string
): Promise<KlingPollStepResult> {
  if (provider === "novart") {
    return checkNovartVideoTaskOnce(taskId);
  }
  if (provider === "skill") {
    return checkKlingSkillTaskOnce(taskId, getFreshKlingAuthorization);
  }

  const baseUrl = process.env.KLING_API_BASE_URL?.replace(/\/$/, "");
  if (!baseUrl) {
    throw new Error("KLING_API_BASE_URL became unavailable during polling");
  }

  return checkImage2VideoStatusOnce(baseUrl, taskId, getFreshKlingAuthorization);
}

/**
 * Download a completed video URL to a local output path.
 */
export async function downloadKlingVideo(videoUrl: string, outputPath: string): Promise<string> {
  const headers =
    getConfiguredProvider() === "novart" ? getNovartDownloadHeaders(videoUrl) : {};
  return downloadRemoteVideo(videoUrl, outputPath, { headers, label: "kling:download" });
}

export async function generateKlingClip(input: GenerateKlingClipInput): Promise<string> {
  const provider = getConfiguredProvider();
  if (provider === "novart") {
    return generateNovartVideoClip(input);
  }
  if (provider === "skill") {
    return generateKlingSkillClip(input, getFreshKlingAuthorization);
  }

  const submission = await submitKlingClipTask(input);
  if (submission.kind === "placeholder") {
    return submission.outputPath;
  }

  const baseUrl = process.env.KLING_API_BASE_URL!.replace(/\/$/, "");
  const videoUrl = await pollKlingTask(baseUrl, submission.taskId, getFreshKlingAuthorization);
  return downloadKlingVideo(videoUrl, input.outputPath);
}

export type PollKlingOptions = PollAsyncTaskOptions & {
  fetchImpl?: typeof fetch;
};

export async function pollKlingTask(
  baseUrl: string,
  taskId: string,
  authorization: string | (() => string | undefined),
  options: PollKlingOptions = {}
): Promise<string> {
  return pollAsyncVideoTask(
    "kling:poll",
    taskId,
    () =>
      checkImage2VideoStatusOnce(baseUrl, taskId, authorization, {
        fetchImpl: options.fetchImpl,
        maxAttempts: 1,
      }),
    options
  );
}
