import { mkdirSync } from "node:fs";
import path from "node:path";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { isD1Configured } from "../cloudflare/config";
import { getD1Database } from "../cloudflare/d1";
import type { EnvRecord } from "../config/env";
import { fetchWithRetry } from "../http/fetchWithRetry";

/** How long a signed session cookie is trusted before D1 is consulted again. */
const SESSION_COOKIE_CACHE_SECONDS = 5 * 60;

function normalizeOriginUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim().replace(/\/$/, "");
  if (!trimmed) return undefined;
  return trimmed.startsWith("http://") || trimmed.startsWith("https://")
    ? trimmed
    : `https://${trimmed}`;
}

export function resolveBaseURL(env: EnvRecord = process.env): string {
  const configured = normalizeOriginUrl(env.BETTER_AUTH_URL);
  if (configured) return configured;
  if (env.VERCEL_ENV === "production") {
    const productionUrl = normalizeOriginUrl(env.VERCEL_PROJECT_PRODUCTION_URL);
    if (productionUrl) return productionUrl;
  }
  const vercelUrl = normalizeOriginUrl(env.VERCEL_URL);
  if (vercelUrl) return vercelUrl;
  return "http://localhost:3000";
}

export function resolveTrustedOrigins(env: EnvRecord = process.env): string[] {
  const origins = new Set<string>();
  const envOrigins = [
    env.BETTER_AUTH_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
    env.VERCEL_URL,
    env.VERCEL_BRANCH_URL,
    ...(env.BETTER_AUTH_TRUSTED_ORIGINS?.split(",") ?? []),
  ];
  for (const raw of envOrigins) {
    const normalized = normalizeOriginUrl(raw);
    if (normalized) origins.add(normalized);
  }
  if (env.NODE_ENV !== "production") {
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
  }
  return [...origins];
}

function resolveAuthSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_SECRET must be configured in production (32+ random characters).");
  }
  return "dev-only-better-auth-secret-do-not-use-in-production-0123456789";
}

function createLocalSqliteFallback() {
  // Uses Node's built-in node:sqlite (Node 22.5+/24) for zero-dependency local offline dev/tests.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (filename: string) => { exec(sql: string): void };
  };
  const dataDir = path.join(process.cwd(), ".data");
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "auth.sqlite"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS "user" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "name" TEXT NOT NULL,
      "email" TEXT NOT NULL UNIQUE,
      "emailVerified" INTEGER NOT NULL DEFAULT 0,
      "image" TEXT,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS "session" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "expiresAt" TEXT NOT NULL,
      "token" TEXT NOT NULL UNIQUE,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL,
      "ipAddress" TEXT,
      "userAgent" TEXT,
      "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS "account" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "accountId" TEXT NOT NULL,
      "providerId" TEXT NOT NULL,
      "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
      "accessToken" TEXT,
      "refreshToken" TEXT,
      "idToken" TEXT,
      "accessTokenExpiresAt" TEXT,
      "refreshTokenExpiresAt" TEXT,
      "scope" TEXT,
      "password" TEXT,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS "verification" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "identifier" TEXT NOT NULL,
      "value" TEXT NOT NULL,
      "expiresAt" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS "rateLimit" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "key" TEXT NOT NULL UNIQUE,
      "count" INTEGER NOT NULL,
      "lastRequest" INTEGER NOT NULL
    );
  `);
  return db;
}

async function sendResetPasswordEmail(userEmail: string, resetUrl: string): Promise<void> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim() || "Photo to Video <onboarding@resend.dev>";

  if (!resendKey) {
    if (process.env.NODE_ENV !== "production") {
      console.log(`[auth] Password reset link for ${userEmail}: ${resetUrl}`);
      return;
    }
    console.warn(`[auth] RESEND_API_KEY is not set; cannot send password reset email to ${userEmail}.`);
    return;
  }

  const response = await fetchWithRetry(
    "https://api.resend.com/emails",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [userEmail],
        subject: "Reset your Photo to Video password",
        html: `<p>Click the link below to reset your password:</p><p><a href="${resetUrl}">${resetUrl}</a></p><p>If you did not request this, you can safely ignore this email.</p>`,
      }),
    },
    {
      timeoutMs: 15_000,
      maxAttempts: 2,
      baseDelayMs: 500,
      label: "auth:resend",
    }
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error(`[auth] Failed to send password reset email (${response.status}): ${body.slice(0, 300)}`);
  }
}

function buildAuthInstance() {
  const database = isD1Configured() ? getD1Database() : createLocalSqliteFallback();

  return betterAuth({
    // Better Auth's built-in D1SqliteDialect auto-detects `{ prepare, batch, exec }`.
    database: database as unknown as Parameters<typeof betterAuth>[0]["database"],
    secret: resolveAuthSecret(),
    baseURL: resolveBaseURL(),
    trustedOrigins: resolveTrustedOrigins(),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      requireEmailVerification: false,
      async sendResetPassword({ user, url }) {
        await sendResetPasswordEmail(user.email, url);
      },
    },
    session: {
      // Keep a signed copy of the session in a short-lived cookie so most session
      // checks are verified locally instead of costing a D1 round-trip.
      // Trade-off: a session revoked from another device stays usable until this
      // cache expires. Pass `disableCookieCache` on checks that must be exact.
      cookieCache: {
        enabled: true,
        maxAge: SESSION_COOKIE_CACHE_SECONDS,
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        // Read-only and requested on every page load and tab focus. Counting it
        // in D1 added two extra queries per call; sign-in, sign-up and password
        // reset keep their database-backed limits.
        "/get-session": false,
      },
    },
    // Minimal surface area: only nextCookies (no SSO / org plugins).
    plugins: [nextCookies()],
  });
}

type AuthInstance = ReturnType<typeof buildAuthInstance>;

let cachedAuth: AuthInstance | null = null;

export function getAuth(): AuthInstance {
  if (!cachedAuth) {
    cachedAuth = buildAuthInstance();
  }
  return cachedAuth;
}
