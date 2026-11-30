import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hasSessionCookieHeader } from "../lib/auth/cookies";
import { buildLoginHref, canonicalizeAuthPath, isPublicPath, sanitizeNextPath } from "../lib/auth/paths";
import { resolveBaseURL, resolveTrustedOrigins } from "../lib/auth/server";
import { getR2Config, isCloudMode, isD1Configured, isR2Configured } from "../lib/cloudflare/config";
import { D1HttpDatabase, normalizeD1Param } from "../lib/cloudflare/d1";
import { parseByteRange, parseIndexParam, serveJobMediaResponse } from "../lib/http/mediaResponse";
import { getStorageObjectKeyForPublicAsset, getStorageObjectKeyForWorkflowFile } from "../lib/jobs/publicAsset";
import { DEFAULT_WORKFLOW_CONFIG } from "../lib/jobs/config";
import { createJobStore } from "../lib/jobs/store";
import { createLocalJobRepository } from "../lib/jobs/store.local";
import { JobAlreadyExistsError, toJobDetailPayload, toPublicJob, type VideoJob } from "../lib/jobs/types";

test("canonicalizeAuthPath normalizes legacy auth routes", () => {
  assert.equal(canonicalizeAuthPath("/auth/login"), "/login");
  assert.equal(canonicalizeAuthPath("/auth/signup"), "/signup");
  assert.equal(canonicalizeAuthPath("/auth/forgot-password"), "/forgot-password");
  assert.equal(canonicalizeAuthPath("/auth/reset-password"), "/reset-password");
  assert.equal(canonicalizeAuthPath("/jobs/123"), "/jobs/123");
});

test("isPublicPath allows canonical and compatibility auth routes", () => {
  assert.equal(isPublicPath("/login"), true);
  assert.equal(isPublicPath("/auth/login"), true);
  assert.equal(isPublicPath("/auth/callback"), true);
  assert.equal(isPublicPath("/"), true);
  assert.equal(isPublicPath("/jobs/123"), false);
});

test("buildLoginHref preserves a safe next path and rejects open-redirect targets", () => {
  assert.equal(buildLoginHref("/jobs/123"), "/login?next=%2Fjobs%2F123");
  assert.equal(buildLoginHref("https://example.com/elsewhere"), "/login");
  assert.equal(buildLoginHref("//evil.com/phish"), "/login");
  assert.equal(buildLoginHref("/.//evil.com"), "/login");
  assert.equal(buildLoginHref("/..//evil.com"), "/login");
  assert.equal(buildLoginHref("/a/..//evil.com"), "/login");
  assert.equal(buildLoginHref("/\t/evil.com"), "/login");
  assert.equal(buildLoginHref("/\\evil.com"), "/login");
  assert.equal(buildLoginHref(""), "/login");
});

test("sanitizeNextPath blocks external and protocol-relative redirects while preserving local paths", () => {
  assert.equal(sanitizeNextPath("/jobs/123?tab=review"), "/jobs/123?tab=review");
  assert.equal(sanitizeNextPath("/auth/login"), "/login");
  assert.equal(sanitizeNextPath("//evil.com"), "/");
  assert.equal(sanitizeNextPath("/.//evil.com"), "/");
  assert.equal(sanitizeNextPath("/..//evil.com"), "/");
  assert.equal(sanitizeNextPath("/a/..//evil.com"), "/");
  assert.equal(sanitizeNextPath("/\t/evil.com"), "/");
  assert.equal(sanitizeNextPath("https://evil.com/path"), "/");
  assert.equal(sanitizeNextPath("/\\evil.com"), "/");
  assert.equal(sanitizeNextPath("javascript:alert(1)"), "/");
  assert.equal(sanitizeNextPath(null), "/");
});

test("hasSessionCookieHeader matches exact session cookie names with non-empty values", () => {
  assert.equal(hasSessionCookieHeader(null), false);
  assert.equal(hasSessionCookieHeader("other=1; better-auth.session_token="), false);
  assert.equal(hasSessionCookieHeader("fake_better-auth.session_token=abc"), false);
  assert.equal(hasSessionCookieHeader("foo=1; better-auth.session_token=tok123"), true);
  assert.equal(hasSessionCookieHeader("__Secure-better-auth.session_token=tok123"), true);
});

test("resolveBaseURL and resolveTrustedOrigins derive origins cleanly from env without hardcoded domains", () => {
  assert.equal(
    resolveBaseURL({
      VERCEL_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "app.example.com",
      VERCEL_URL: "app-abc123.vercel.app",
    }),
    "https://app.example.com"
  );
  assert.equal(
    resolveBaseURL({
      VERCEL_ENV: "preview",
      VERCEL_PROJECT_PRODUCTION_URL: "app.example.com",
      VERCEL_URL: "app-pr-1.vercel.app",
    }),
    "https://app-pr-1.vercel.app"
  );
  assert.deepEqual(
    resolveTrustedOrigins({
      NODE_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "app.example.com",
      VERCEL_URL: "https://app-pr-1.vercel.app/",
      VERCEL_BRANCH_URL: "app-git-main.vercel.app",
      BETTER_AUTH_TRUSTED_ORIGINS: "https://studio.example.com/, alias.example.com",
    }),
    [
      "https://app.example.com",
      "https://app-pr-1.vercel.app",
      "https://app-git-main.vercel.app",
      "https://studio.example.com",
      "https://alias.example.com",
    ]
  );
  assert.deepEqual(resolveTrustedOrigins({ NODE_ENV: "development" }), [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);
});

test("getStorageObjectKeyForWorkflowFile infers source and generated asset keys", () => {
  assert.equal(
    getStorageObjectKeyForWorkflowFile("job-123", "/tmp/job-123/source/source-1.jpg"),
    "job-123/source/source-1.jpg"
  );
  assert.equal(
    getStorageObjectKeyForWorkflowFile("job-123", "/tmp/job-123/generated/frame-1.png"),
    "job-123/generated/frame-1.png"
  );
  assert.equal(
    getStorageObjectKeyForWorkflowFile("job-123", "job-123/generated/frame-1.png"),
    "job-123/generated/frame-1.png"
  );
});

test("getStorageObjectKeyForPublicAsset matches stored source and frame assets by filename", () => {
  const sourceImages = [
    { path: "job-123/source/source-1.jpg" },
    { path: "job-123/source/source-2.jpg" }
  ];
  const generatedFrames = [
    "job-123/generated/frame-1.png",
    "job-123/generated/frame-2.png"
  ];

  assert.equal(
    getStorageObjectKeyForPublicAsset("source-2.jpg", sourceImages, generatedFrames),
    "job-123/source/source-2.jpg"
  );
  assert.equal(
    getStorageObjectKeyForPublicAsset("frame-1.png", sourceImages, generatedFrames),
    "job-123/generated/frame-1.png"
  );
  assert.equal(
    getStorageObjectKeyForPublicAsset("missing.png", sourceImages, generatedFrames),
    undefined
  );
});

test("Cloudflare D1 and R2 configuration helpers validate required env vars", () => {
  const fullEnv = {
    CLOUDFLARE_ACCOUNT_ID: "acc-123",
    CLOUDFLARE_D1_DATABASE_ID: "db-456",
    CLOUDFLARE_API_TOKEN: "tok-789",
    R2_ACCESS_KEY_ID: "r2-key",
    R2_SECRET_ACCESS_KEY: "r2-secret",
    R2_BUCKET_NAME: "photo-to-video-assets",
  };
  assert.equal(isD1Configured(fullEnv), true);
  assert.equal(isR2Configured(fullEnv), true);
  assert.equal(isCloudMode(fullEnv), true);
  assert.equal(getR2Config(fullEnv).endpoint, "https://acc-123.r2.cloudflarestorage.com");

  const partialEnv = { CLOUDFLARE_ACCOUNT_ID: "acc-123" };
  assert.equal(isD1Configured(partialEnv), false);
  assert.equal(isR2Configured(partialEnv), false);
  assert.equal(isCloudMode(partialEnv), false);
});

test("D1HttpDatabase executes parameterized SQL over Cloudflare REST API", async () => {
  let seenUrl = "";
  let seenBody: { sql: string; params: unknown[] } | null = null;

  const mockFetch: typeof fetch = async (input, init) => {
    seenUrl = String(input);
    seenBody = JSON.parse(String(init?.body)) as { sql: string; params: unknown[] };
    return new Response(
      JSON.stringify({
        success: true,
        result: [
          {
            success: true,
            results: [{ id: "u1", email: "a@example.com" }],
            meta: { changes: 1, last_row_id: 1 },
          },
        ],
      }),
      { status: 200 }
    );
  };

  const db = new D1HttpDatabase(
    { accountId: "acc1", databaseId: "db1", apiToken: "secret-tok" },
    { fetchImpl: mockFetch }
  );

  // Duck-type check expected by Better Auth's D1SqliteDialect
  assert.equal(typeof db.prepare, "function");
  assert.equal(typeof db.batch, "function");
  assert.equal(typeof db.exec, "function");

  const now = new Date("2026-11-23T12:00:00.000Z");
  const row = await db
    .prepare("SELECT id, email FROM user WHERE createdAt <= ? AND emailVerified = ?")
    .bind(now, true)
    .first<{ id: string; email: string }>();

  assert.equal(seenUrl, "https://api.cloudflare.com/client/v4/accounts/acc1/d1/database/db1/query");
  assert.deepEqual(seenBody, {
    sql: "SELECT id, email FROM user WHERE createdAt <= ? AND emailVerified = ?",
    params: ["2026-11-23T12:00:00.000Z", 1],
  });
  assert.deepEqual(row, { id: "u1", email: "a@example.com" });
  assert.equal(normalizeD1Param(undefined), null);
  assert.equal(normalizeD1Param(false), 0);
});

test("toPublicJob and toJobDetailPayload omit internal rootDir without mutating the source job", () => {
  const job: VideoJob = {
    id: "job-public-1",
    userId: "user-1",
    status: "awaiting_review",
    rootDir: "/tmp/job-public-1",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:01:00.000Z",
    sourceImages: [{ name: "room.jpg", path: "job-public-1/source/source-1.jpg", size: 512, type: "image/jpeg" }],
    generatedFrames: ["job-public-1/generated/frame-1.png"],
    generatedClips: [],
    config: DEFAULT_WORKFLOW_CONFIG,
    steps: [],
  };

  const pub = toPublicJob(job);
  assert.equal("rootDir" in pub, false);
  assert.equal(pub.id, "job-public-1");
  assert.equal(job.rootDir, "/tmp/job-public-1");

  const detail = toJobDetailPayload(job, true);
  assert.equal("rootDir" in detail, false);
  assert.equal(detail.judgeEnabled, true);
});

test("parseByteRange handles standard, open-ended, suffix, and unsatisfiable ranges", () => {
  assert.deepEqual(parseByteRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseByteRange("bytes=50-", 100), { start: 50, end: 99 });
  assert.deepEqual(parseByteRange("bytes=80-999", 100), { start: 80, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-20", 100), { start: 80, end: 99 });
  assert.equal(parseByteRange("bytes=100-110", 100), "invalid");
  assert.equal(parseByteRange("bytes=50-20", 100), "invalid");
  assert.equal(parseByteRange("bytes=abc-def", 100), "invalid");
  assert.equal(parseByteRange("items=0-5", 100), "invalid");

  assert.equal(parseIndexParam("0"), 0);
  assert.equal(parseIndexParam("12"), 12);
  assert.equal(parseIndexParam("0abc"), null);
  assert.equal(parseIndexParam("-1"), null);
  assert.equal(parseIndexParam("1.5"), null);
  assert.equal(parseIndexParam(""), null);
});

test("serveJobMediaResponse serves local files, returns 404 on missing files, and streams validated byte ranges", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "p2v-media-test-"));
  const filePath = path.join(tmpDir, "clip.mp4");
  await writeFile(filePath, Buffer.from("0123456789abcdef"));

  try {
    const missing = await serveJobMediaResponse({
      storageKeyOrPath: path.join(tmpDir, "missing.mp4"),
      contentType: "video/mp4",
      notFoundMessage: "Clip missing",
    });
    assert.equal(missing.status, 404);
    assert.equal(await missing.text(), "Clip missing");

    const full = await serveJobMediaResponse({
      storageKeyOrPath: filePath,
      contentType: "video/mp4",
      downloadFilename: "interior.mp4",
    });
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-disposition"), 'attachment; filename="interior.mp4"');
    assert.equal(await full.text(), "0123456789abcdef");

    const partial = await serveJobMediaResponse({
      storageKeyOrPath: filePath,
      contentType: "video/mp4",
      request: new Request("http://localhost/clip", { headers: { range: "bytes=4-7" } }),
      supportRange: true,
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), "bytes 4-7/16");
    assert.equal(partial.headers.get("content-length"), "4");
    assert.equal(await partial.text(), "4567");

    const invalid = await serveJobMediaResponse({
      storageKeyOrPath: filePath,
      contentType: "video/mp4",
      request: new Request("http://localhost/clip", { headers: { range: "bytes=50-60" } }),
      supportRange: true,
    });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("content-range"), "bytes */16");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("local job repository blocks path traversal IDs and duplicate job overwrites", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "p2v-local-repo-test-"));
  const repo = createLocalJobRepository(tmpDir);
  const store = createJobStore(() => repo);

  try {
    assert.equal(await repo.getJob("../outside"), null);
    assert.equal(await repo.getJob("nested/id"), null);
    assert.equal(await repo.getJob(".."), null);
    await assert.rejects(() => repo.ensureJobDirs("../escape"), /invalid job id/i);
    await assert.rejects(() => repo.ensureJobDirs("a/b"), /invalid job id/i);

    await store.createJob(
      [{ name: "a.jpg", path: "a.jpg", size: 10, type: "image/jpeg" }],
      "job-safe-1",
      "japandi",
      "9:16",
      "1080p",
      undefined,
      "user-owner"
    );

    await assert.rejects(
      () =>
        store.createJob(
          [{ name: "b.jpg", path: "b.jpg", size: 10, type: "image/jpeg" }],
          "job-safe-1",
          "japandi",
          "9:16",
          "1080p",
          undefined,
          "user-attacker"
        ),
      (err: unknown) => err instanceof JobAlreadyExistsError && err.jobId === "job-safe-1"
    );

    const saved = await store.getJob("job-safe-1");
    assert.equal(saved?.userId, "user-owner");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
