import test from "node:test";
import assert from "node:assert/strict";
import { buildGeminiGenerateContentUrl, getImageGenerationConfig, readGeminiJsonResponse } from "../lib/providers/geminiCompat";
import { getJudgeLLMConfig, getLLMConfig } from "../lib/providers/llmConfig";
import { extractNanoBananaPrompt } from "../lib/providers/nanoBanana";
import { ProviderHttpError, findString, pollAsyncVideoTask } from "../lib/providers/videoCommon";
import {
  getJobStaleThresholds,
  getJudgeThreshold,
  getPipelineConcurrencyConfig,
  getVideoPollingConfig,
  isPreviewFallbackAllowed,
  parseBooleanEnv,
  parsePositiveIntEnv,
} from "../lib/config/env";
import { extensionForImage, inferImageMimeType, inferVideoMimeType } from "../lib/media/mime";
import { sameOriginBearerHeaders } from "../lib/http/fetchWithRetry";
import { buildKlingAuthorization, createKlingJwt, describeKlingJwt } from "../lib/providers/klingAuth";
import { buildKlingSkillRequestBody, fillKlingSkillTemplate } from "../lib/providers/klingSkill";
import {
  buildNovartVideoRequestBody,
  checkNovartVideoTaskOnce,
  extractNovartVideoTaskId,
  extractNovartVideoUrl,
  getNovartDownloadHeaders,
  getNovartVideoConfig,
  normalizeNovartVideoAspectRatio,
  normalizeNovartVideoDuration,
  normalizeNovartVideoResolution,
  pollNovartVideoTask
} from "../lib/providers/novartVideo";

test("Gemini-compatible base URL is converted to generateContent endpoint", () => {
  assert.equal(
    buildGeminiGenerateContentUrl("https://third-party.example/v1beta", "gemini-2.5-flash-image"),
    "https://third-party.example/v1beta/models/gemini-2.5-flash-image:generateContent"
  );
});

test("image generation config reads IMAGE_* env vars", () => {
  assert.deepEqual(
    getImageGenerationConfig({
      IMAGE_BASE_URL: "https://www.xinroute.com",
      IMAGE_API_KEY: "image-key",
      IMAGE_MODEL: "gemini-3-pro-image-preview",
      IMAGE_API_FORMAT: "gemini-native"
    }),
    {
      baseUrl: "https://www.xinroute.com",
      apiKey: "image-key",
      model: "gemini-3-pro-image-preview",
      format: "gemini-native"
    }
  );
});

test("judge LLM config falls back to LLM_* when no JUDGE_* overrides are set", () => {
  assert.deepEqual(
    getJudgeLLMConfig({ LLM_BASE_URL: "https://llm.example/", LLM_API_KEY: "llm-key", LLM_MODEL: "agnes-2.0-flash" }),
    { baseUrl: "https://llm.example", apiKey: "llm-key", model: "agnes-2.0-flash" }
  );
});

test("JUDGE_MODEL overrides only the model, reusing the LLM endpoint and key", () => {
  assert.deepEqual(
    getJudgeLLMConfig({ LLM_BASE_URL: "https://llm.example", LLM_API_KEY: "llm-key", LLM_MODEL: "agnes-2.0-flash", JUDGE_MODEL: "agnes-2.0-pro" }),
    { baseUrl: "https://llm.example", apiKey: "llm-key", model: "agnes-2.0-pro" }
  );
});

test("JUDGE_LLM_BASE_URL and JUDGE_LLM_API_KEY point the judge at a separate endpoint", () => {
  assert.deepEqual(
    getJudgeLLMConfig({
      LLM_BASE_URL: "https://llm.example", LLM_API_KEY: "llm-key", LLM_MODEL: "agnes-2.0-flash",
      JUDGE_LLM_BASE_URL: "https://judge.example/", JUDGE_LLM_API_KEY: "judge-key", JUDGE_MODEL: "strong-vision-1"
    }),
    { baseUrl: "https://judge.example", apiKey: "judge-key", model: "strong-vision-1" }
  );
});

test("judge LLM config is null when neither JUDGE_* nor LLM_* credentials exist", () => {
  assert.equal(getJudgeLLMConfig({}), null);
});

test("Gemini-compatible response parser reports HTML endpoint mistakes clearly", async () => {
  const response = new Response("<!doctype html><html></html>", {
    status: 200,
    headers: { "Content-Type": "text/html" }
  });

  await assert.rejects(
    () => readGeminiJsonResponse(response),
    /returned text\/html instead of JSON.*IMAGE_BASE_URL/i
  );
});

test("Kling official access key and secret key produce a JWT bearer token", () => {
  const token = createKlingJwt("access-key", "secret-key", 1000);
  const [header, payload, signature] = token.split(".");

  assert.ok(header);
  assert.ok(payload);
  assert.ok(signature);
  assert.deepEqual(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")), {
    iss: "access-key",
    exp: 2800,
    nbf: 995
  });
  assert.match(buildKlingAuthorization({ accessKey: "access-key", secretKey: "secret-key", nowSeconds: 1000 }) ?? "", /^Bearer /);
});

test("Kling JWT description matches official token timing rules", () => {
  assert.deepEqual(describeKlingJwt("access-key", "secret-key", 1000), {
    token: createKlingJwt("access-key", "secret-key", 1000),
    authorization: `Bearer ${createKlingJwt("access-key", "secret-key", 1000)}`,
    issuedTo: "access-key",
    notBefore: 995,
    expiresAt: 2800,
    ttlSeconds: 1800
  });
});

test("Kling Skill request template replaces workflow placeholders", () => {
  const body = fillKlingSkillTemplate(
    '{"effect_scene":"{{effectScene}}","image":"{{firstFrameUrl}}","tail":"{{lastFrameUrl}}","prompt":"{{prompt}}","duration":{{clipSeconds}}}',
    {
      effectScene: "interior-pan",
      firstFrameUrl: "https://cdn.example/first.png",
      lastFrameUrl: "https://cdn.example/last.png",
      prompt: "Slow camera move",
      clipSeconds: 3,
      aspectRatio: "16:9"
    }
  );

  assert.deepEqual(body, {
    effect_scene: "interior-pan",
    image: "https://cdn.example/first.png",
    tail: "https://cdn.example/last.png",
    prompt: "Slow camera move",
    duration: 3
  });
});

test("Kling Skill default body uses effect_scene and input image URLs", () => {
  assert.deepEqual(
    buildKlingSkillRequestBody({
      effectScene: "interior-pan",
      model: "video-3.0-omni",
      resolution: "1080p",
      nativeAudio: true,
      audioSync: true,
      firstFrameUrl: "https://cdn.example/first.png",
      lastFrameUrl: "https://cdn.example/last.png",
      prompt: "Slow camera move",
      clipSeconds: 3,
      aspectRatio: "16:9"
    }),
    {
      effect_scene: "interior-pan",
      model: "video-3.0-omni",
      resolution: "1080p",
      input: {
        image: "https://cdn.example/first.png",
        image_tail: "https://cdn.example/last.png"
      },
      prompt: "Slow camera move",
      duration: 3,
      aspect_ratio: "16:9",
      native_audio: true,
      audio_sync: true
    }
  );
});

test("Novart video config reuses IMAGE_API_KEY / IMAGE_BASE_URL and ignores Kling AK/SK", () => {
  assert.deepEqual(
    getNovartVideoConfig({
      IMAGE_BASE_URL: "https://www.novartstudio.art/v1/",
      IMAGE_API_KEY: "nova_shared_key",
      KLING_ACCESS_KEY: "kling-ak",
      KLING_SECRET_KEY: "kling-sk",
      KLING_MODEL: "nova-video-k-3",
      KLING_DURATION_SECONDS: "3"
    }),
    {
      baseUrl: "https://www.novartstudio.art/v1",
      apiKey: "nova_shared_key",
      model: "nova-video-k-3",
      durationSeconds: 3,
      resolution: undefined,
      generateAudio: true
    }
  );

  assert.equal(
    getNovartVideoConfig({
      KLING_API_BASE_URL: "https://www.novartstudio.art/v1",
      KLING_API_KEY: "nova_video_key",
      KLING_SOUND: "off"
    })?.generateAudio,
    false
  );
});

test("Novart video normalizers clamp aspect_ratio, resolution, and duration for nova-video-k-3", () => {
  assert.equal(normalizeNovartVideoAspectRatio("16:9", "nova-video-k-3"), "16:9");
  assert.equal(normalizeNovartVideoAspectRatio("9:16", "nova-video-k-3"), "9:16");
  assert.equal(normalizeNovartVideoAspectRatio("3:4", "nova-video-k-3"), "9:16");
  assert.equal(normalizeNovartVideoAspectRatio("1:1", "nova-video-k-3"), "16:9");
  assert.equal(normalizeNovartVideoAspectRatio("3:4", "nova-video-s-2-pro"), "3:4");

  assert.equal(normalizeNovartVideoResolution("720p", "nova-video-k-3"), "720p");
  assert.equal(normalizeNovartVideoResolution("1080p", "nova-video-k-3"), "1080p");
  assert.equal(normalizeNovartVideoResolution("4k", "nova-video-k-3"), "1080p");

  assert.equal(normalizeNovartVideoDuration(3, "nova-video-k-3"), "3s");
  assert.equal(normalizeNovartVideoDuration(1, "nova-video-k-3"), "3s");
  assert.equal(normalizeNovartVideoDuration(20, "nova-video-k-3"), "15s");
  assert.equal(normalizeNovartVideoDuration(3, "nova-video-s-2-pro"), "4s");

  assert.deepEqual(
    buildNovartVideoRequestBody({
      model: "nova-video-k-3",
      prompt: "Smooth transition",
      firstFrameDataUri: "data:image/jpeg;base64,AAA",
      lastFrameDataUri: "data:image/png;base64,BBB",
      aspectRatio: "3:4",
      durationSeconds: 3,
      resolution: "4k",
      generateAudio: true
    }),
    {
      model: "nova-video-k-3",
      prompt: "Smooth transition",
      reference_images: ["data:image/jpeg;base64,AAA", "data:image/png;base64,BBB"],
      duration: "3s",
      resolution: "1080p",
      aspect_ratio: "9:16",
      generate_audio: true
    }
  );
});

test("Novart video helpers extract taskId, resolve video URLs, and scope download auth headers", () => {
  assert.equal(extractNovartVideoTaskId({ ok: true, data: { task_id: "vid_123" } }), "vid_123");
  assert.equal(extractNovartVideoTaskId({ id: "vid_456" }), "vid_456");

  assert.equal(
    extractNovartVideoUrl(
      { data: [{ url: "/v1/files/videos/vid_123/results/0/content" }] },
      "https://www.novartstudio.art/v1"
    ),
    "https://www.novartstudio.art/v1/files/videos/vid_123/results/0/content"
  );

  assert.equal(
    extractNovartVideoUrl(
      {
        results: [
          {
            download_url: "https://www.novartstudio.art/v1/files/videos/vid_123/results/0/content",
            signed_download_url: "https://cdn.example/signed.mp4?sig=abc"
          }
        ]
      },
      "https://www.novartstudio.art/v1"
    ),
    "https://cdn.example/signed.mp4?sig=abc"
  );

  const env = {
    KLING_API_BASE_URL: "https://www.novartstudio.art/v1",
    IMAGE_API_KEY: "nova_key"
  };
  assert.deepEqual(
    getNovartDownloadHeaders("https://www.novartstudio.art/v1/files/videos/vid_123/results/0/content", env),
    { Authorization: "Bearer nova_key" }
  );
  assert.deepEqual(
    getNovartDownloadHeaders("https://cdn.example/signed.mp4?sig=abc", env),
    {}
  );
});

test("Novart video polling handles in-progress status, /results fallback, and terminal failures", async () => {
  const cfg = {
    baseUrl: "https://www.novartstudio.art/v1",
    apiKey: "nova_key",
    model: "nova-video-k-3",
    generateAudio: true
  };

  let calls = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    calls += 1;
    if (calls === 1) {
      return new Response(
        JSON.stringify({ ok: true, data: { status: "running", url: "https://www.novartstudio.art/v1/videos/t1" } }),
        { status: 200 }
      );
    }
    if (url.endsWith("/videos/t1")) {
      return new Response(JSON.stringify({ ok: true, data: { status: "succeeded" } }), { status: 200 });
    }
    if (url.endsWith("/videos/t1/results")) {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            results: [{ download_url: "/v1/files/videos/t1/results/0/content" }]
          }
        }),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };

  const finalUrl = await pollNovartVideoTask("t1", {
    config: cfg,
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
    attempts: 5,
    intervalMs: 1
  });
  assert.equal(finalUrl, "https://www.novartstudio.art/v1/files/videos/t1/results/0/content");

  const failCheck = await checkNovartVideoTaskOnce("t2", {
    config: cfg,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ ok: true, data: { status: "failed", error: { message: "moderation rejected" } } }),
        { status: 200 }
      )
  });
  assert.deepEqual(failCheck, { status: "failed", error: "moderation rejected" });
});

test("centralized env config parsers enforce bounds and preview fallback rules", () => {
  assert.equal(parsePositiveIntEnv(undefined, 5), 5);
  assert.equal(parsePositiveIntEnv("0", 5), 5);
  assert.equal(parsePositiveIntEnv("abc", 5), 5);
  assert.equal(parsePositiveIntEnv("3.9", 5), 3);

  assert.equal(parseBooleanEnv("on", false), true);
  assert.equal(parseBooleanEnv("off", true), false);
  assert.equal(parseBooleanEnv("", true), true);

  assert.equal(isPreviewFallbackAllowed({ NODE_ENV: "development" }), true);
  assert.equal(isPreviewFallbackAllowed({ NODE_ENV: "development", ALLOW_PREVIEW_FALLBACK: "false" }), false);
  assert.equal(isPreviewFallbackAllowed({ NODE_ENV: "production" }), false);
  assert.equal(isPreviewFallbackAllowed({ NODE_ENV: "production", ALLOW_PREVIEW_FALLBACK: "true" }), true);

  assert.deepEqual(getPipelineConcurrencyConfig({}), {
    imagePhase: 2,
    videoPhase: 3,
    inngestGlobal: 5,
    judge: 2,
    ffmpegConcurrency: 2,
    ffmpegThreads: 2,
    ffmpegTimeoutMs: 180_000,
  });
  assert.deepEqual(getVideoPollingConfig({ KLING_POLL_ATTEMPTS: "10", KLING_POLL_INTERVAL_MS: "2000" }), {
    attempts: 10,
    intervalMs: 2000,
    intervalSeconds: 5,
  });
  assert.equal(getJudgeThreshold({ JUDGE_THRESHOLD: "82" }), 82);
  assert.equal(getJobStaleThresholds({}).runningMs, 10 * 60 * 1000);
  assert.equal(getLLMConfig({ LLM_BASE_URL: "https://llm.example/", LLM_API_KEY: "k" })?.model, "gpt-5.4");
});

test("media MIME and extension helpers normalize filenames and types", () => {
  assert.equal(inferImageMimeType("/tmp/frame.PNG"), "image/png");
  assert.equal(inferImageMimeType("room.webp"), "image/webp");
  assert.equal(inferImageMimeType("photo.heic"), "image/heic");
  assert.equal(inferImageMimeType("photo.jpg"), "image/jpeg");
  assert.equal(inferVideoMimeType("clip.webm"), "video/webm");
  assert.equal(inferVideoMimeType("clip.mp4"), "video/mp4");
  assert.equal(extensionForImage("living.png", "image/jpeg"), ".png");
  assert.equal(extensionForImage("upload", "image/webp"), ".webp");
  assert.equal(extensionForImage("bad.extensiontoolong", "image/heic"), ".heic");
  assert.equal(extensionForImage("payload.html", "image/jpeg"), ".jpg");
  assert.equal(extensionForImage("vector.svg", "image/png"), ".png");
  assert.equal(extensionForImage("script.exe", "image/webp"), ".webp");

  assert.deepEqual(
    sameOriginBearerHeaders("https://api.example.com/v1/files/img.png", "https://api.example.com/v1", "secret"),
    { Authorization: "Bearer secret" }
  );
  assert.deepEqual(
    sameOriginBearerHeaders("https://s3.amazonaws.com/bucket/img.png?sig=1", "https://api.example.com/v1", "secret"),
    {}
  );
  assert.deepEqual(
    sameOriginBearerHeaders("not-a-url", "https://api.example.com/v1", "secret"),
    {}
  );
});

test("pollAsyncVideoTask fails fast on non-retryable HTTP status and terminal failures even with timeout wording", async () => {
  let badReqCalls = 0;
  await assert.rejects(
    () =>
      pollAsyncVideoTask(
        "test:poll",
        "t-400",
        async () => {
          badReqCalls += 1;
          throw new ProviderHttpError("bad request: upstream network timeout", 400);
        },
        { attempts: 5, intervalMs: 1, sleepImpl: async () => {} }
      ),
    /bad request/
  );
  assert.equal(badReqCalls, 1);

  let terminalCalls = 0;
  await assert.rejects(
    () =>
      pollAsyncVideoTask(
        "test:poll",
        "t-failed-timeout",
        async () => {
          terminalCalls += 1;
          return { status: "failed", error: "Generation timed out on worker" };
        },
        { attempts: 5, intervalMs: 1, sleepImpl: async () => {} }
      ),
    /Generation timed out/
  );
  assert.equal(terminalCalls, 1);

  let sleepCalls = 0;
  await assert.rejects(
    () =>
      pollAsyncVideoTask(
        "test:poll",
        "t-exhaust",
        async () => ({ status: "processing" }),
        {
          attempts: 3,
          intervalMs: 1,
          sleepImpl: async () => {
            sleepCalls += 1;
          },
        }
      ),
    /timed out after 3 polls/
  );
  assert.equal(sleepCalls, 2);

  let step = 0;
  const result = await pollAsyncVideoTask(
    "test:poll",
    "t-ok",
    async () => {
      step += 1;
      if (step === 1) throw new ProviderHttpError("gateway timeout", 504);
      if (step === 2) return { status: "processing" };
      return { status: "succeed", videoUrl: "https://cdn.example/done.mp4" };
    },
    { attempts: 5, intervalMs: 1, maxConsecutiveErrors: 2, sleepImpl: async () => {} }
  );
  assert.equal(result, "https://cdn.example/done.mp4");
  assert.equal(step, 3);
  assert.equal(findString({ data: { nested: { id: " abc " } } }, ["missing", "data.nested.id"]), "abc");
});

test("extractNanoBananaPrompt parses the 4-section LLM output format", () => {
  const raw = `1. Concept Title: Warm Japandi Living Room
2. Design Direction: Calm oak sanctuary.
3. Clutter Assessment: Remove cardboard boxes.
4. Nano Banana Prompt: [Scene Lock] Keep exact walls -> [Lighting] Warm diffused daylight.`;
  assert.equal(
    extractNanoBananaPrompt(raw),
    "[Scene Lock] Keep exact walls -> [Lighting] Warm diffused daylight."
  );
});
