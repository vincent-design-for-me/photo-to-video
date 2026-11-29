const AUTH_PATH_ALIASES: Record<string, string> = {
  "/auth/login": "/login",
  "/auth/signup": "/signup",
  "/auth/forgot-password": "/forgot-password",
  "/auth/reset-password": "/reset-password",
};

const PUBLIC_PATHS = new Set([
  "/",
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/auth/callback",
  "/library",
]);

export function canonicalizeAuthPath(pathname: string): string {
  return AUTH_PATH_ALIASES[pathname] ?? pathname;
}

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(canonicalizeAuthPath(pathname));
}

function isSafeRelativePath(candidate: string): boolean {
  return (
    candidate.startsWith("/") &&
    !candidate.startsWith("//") &&
    !candidate.includes("\\") &&
    !/[\x00-\x1f\x7f]/.test(candidate)
  );
}

function resolveSafeNextPath(rawPath?: string | null): string | null {
  const trimmed = rawPath?.trim() ?? "";
  if (!trimmed || !isSafeRelativePath(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed, "http://localhost");
    const normalizedPath = canonicalizeAuthPath(parsed.pathname);
    if (
      parsed.origin !== "http://localhost" ||
      !normalizedPath.startsWith("/") ||
      normalizedPath.startsWith("//")
    ) {
      return null;
    }
    return `${normalizedPath}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * Validate and normalize an untrusted post-auth redirect target (`?next=...`).
 * Rejects external origins, protocol-relative URLs (`//evil.com`), dot-segment
 * normalization bypasses (`/.//evil.com`), control characters, and backslash tricks.
 */
export function sanitizeNextPath(rawPath?: string | null): string {
  return resolveSafeNextPath(rawPath) ?? "/";
}

export function buildLoginHref(nextPath?: string): string {
  const safeNext = resolveSafeNextPath(nextPath);
  return safeNext ? `/login?next=${encodeURIComponent(safeNext)}` : "/login";
}
