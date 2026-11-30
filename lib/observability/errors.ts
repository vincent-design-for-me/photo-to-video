/**
 * Extract a clean, non-empty error message from an unknown thrown value.
 * Never returns empty strings or `"[object Object]"`.
 */
export function formatErrorMessage(error: unknown, fallback = "Unknown error"): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message) return message;
  }
  if (typeof error === "string") {
    const message = error.trim();
    if (message) return message;
  }
  return fallback;
}
