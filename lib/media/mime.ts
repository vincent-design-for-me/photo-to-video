/**
 * Browser-safe media constants, MIME inference, and upload extension rules.
 * Single source of truth shared by UI upload controls, API routes, and providers.
 */

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB per image

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

export const BROWSER_ACCEPTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

function extractExtension(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot).toLowerCase();
}

export function inferImageMimeType(filePath: string): string {
  const ext = extractExtension(filePath);
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".heic") return "image/heic";
  if (ext === ".heif") return "image/heif";
  return "image/jpeg";
}

export function inferVideoMimeType(filePath: string): string {
  const ext = extractExtension(filePath);
  return ext === ".webm" ? "video/webm" : "video/mp4";
}

const SAFE_IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"]);

export function extensionForImage(name: string, mimeType: string): string {
  const fromName = extractExtension(name);
  if (fromName && SAFE_IMAGE_EXTENSIONS.has(fromName)) return fromName;
  const normalized = mimeType.trim().toLowerCase();
  if (normalized === "image/png") return ".png";
  if (normalized === "image/webp") return ".webp";
  if (normalized === "image/heic") return ".heic";
  if (normalized === "image/heif") return ".heif";
  return ".jpg";
}
