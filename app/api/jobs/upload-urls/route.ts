import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { isR2Configured } from "@/lib/cloudflare/config";
import { MAX_JOB_IMAGES } from "@/lib/jobs/config";
import { requireAuthenticatedUserId } from "@/lib/jobs/ownership";
import { createSignedUploadUrl, storageKey } from "@/lib/jobs/storage";
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_BYTES,
  extensionForImage,
} from "@/lib/media/mime";
import { formatErrorMessage } from "@/lib/observability/errors";

type UploadFileMeta = {
  name?: unknown;
  type?: unknown;
  size?: unknown;
};

export async function POST(request: Request) {
  if (!isR2Configured()) {
    return new NextResponse("Direct upload requires Cloudflare R2 configuration", { status: 501 });
  }

  const auth = await requireAuthenticatedUserId();
  if (auth.response) return auth.response;

  const body = (await request.json().catch(() => null)) as { files?: UploadFileMeta[] } | null;
  const files = body?.files;
  if (!Array.isArray(files) || files.length === 0) {
    return new NextResponse("Upload at least one image", { status: 400 });
  }
  if (files.length > MAX_JOB_IMAGES) {
    return new NextResponse(`Upload a maximum of ${MAX_JOB_IMAGES} images`, { status: 400 });
  }

  const jobId = randomUUID();
  const uploads = [];

  for (const [index, meta] of files.entries()) {
    const name = typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : `photo-${index + 1}.jpg`;
    const type = typeof meta.type === "string" && meta.type.trim() ? meta.type.trim().toLowerCase() : "image/jpeg";
    const size = typeof meta.size === "number" && Number.isFinite(meta.size) && meta.size >= 0 ? meta.size : 0;

    if (!ALLOWED_UPLOAD_MIME_TYPES.has(type)) {
      return new NextResponse(`Unsupported image type "${type}" for ${name}`, { status: 400 });
    }
    if (size > MAX_UPLOAD_BYTES) {
      return new NextResponse(`Image "${name}" exceeds the 25 MB per-file limit`, { status: 400 });
    }

    const ext = extensionForImage(name, type);
    const key = storageKey(jobId, `source/source-${index + 1}${ext}`);

    try {
      const signed = await createSignedUploadUrl(key, type);
      uploads.push({
        index,
        key,
        path: signed.path,
        signedUrl: signed.signedUrl,
        name,
        type,
        size,
      });
    } catch (error) {
      return new NextResponse(formatErrorMessage(error, "Failed to prepare upload URL"), { status: 500 });
    }
  }

  return NextResponse.json({ jobId, uploads });
}
