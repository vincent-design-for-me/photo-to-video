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
  return PUBLIC_PATHS.has(canonicalizeAuthPath(pathname)) || pathname === "/auth/callback";
}

function isSafeRelativePath(candidate: string): boolean {
  return (
    candidate.startsWith("/") &&
    !candidate.startsWith("//") &&
    !candidate.includes("\\") &&
    !/[\r\n]/.test(candidate)
  );
}

/**
 * Validate and normalize an untrusted post-auth redirect target (`?next=...`).
 * Rejects external origins, protocol-relative URLs (`//evil.com`), and backslash tricks.
 */
export function sanitizeNextPath(rawPath?: string | null): string {
  const trimmed = rawPath?.trim() ?? "";
  if (!trimmed || !isSafeRelativePath(trimmed)) {
    return "/";
  }

  try {
    const parsed = new URL(trimmed, "http://localhost");
    if (parsed.origin !== "http://localhost") {
      return "/";
    }
    return `${canonicalizeAuthPath(parsed.pathname)}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

export function buildLoginHref(nextPath?: string): string {
  const trimmed = nextPath?.trim() ?? "";
  if (!trimmed || !isSafeRelativePath(trimmed)) {
    return "/login";
  }

  return `/login?next=${encodeURIComponent(sanitizeNextPath(trimmed))}`;
}
