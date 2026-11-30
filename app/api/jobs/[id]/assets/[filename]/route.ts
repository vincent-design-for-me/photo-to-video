import path from "node:path";
import { NextResponse } from "next/server";
import { isR2Configured } from "@/lib/cloudflare/config";
import { serveJobMediaResponse } from "@/lib/http/mediaResponse";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { getStorageObjectKeyForPublicAsset } from "@/lib/jobs/publicAsset";
import { getJob } from "@/lib/jobs/store";
import { fileExists } from "@/lib/media/files";
import { inferImageMimeType } from "@/lib/media/mime";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; filename: string }> }
) {
  const { id, filename } = await context.params;

  const safe = path.basename(filename);
  if (safe !== filename || safe.includes("..")) {
    return new NextResponse("Invalid filename", { status: 400 });
  }

  if (isR2Configured()) {
    const owned = await requireOwnedJob(id);
    if (owned.response) return owned.response;
    const { job } = owned;
    const storageKey = getStorageObjectKeyForPublicAsset(filename, job.sourceImages, job.generatedFrames);
    if (!storageKey) {
      return new NextResponse("Asset not found", { status: 404 });
    }
    return serveJobMediaResponse({
      storageKeyOrPath: storageKey,
      contentType: inferImageMimeType(storageKey),
    });
  }

  const job = await getJob(id);
  if (!job) {
    return new NextResponse("Job not found", { status: 404 });
  }

  const candidates = [
    path.join(job.rootDir, "source", safe),
    path.join(job.rootDir, "generated", safe),
  ];

  let filePath: string | undefined;
  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      filePath = candidate;
      break;
    }
  }

  if (!filePath) {
    return new NextResponse("Asset not found", { status: 404 });
  }

  return serveJobMediaResponse({
    storageKeyOrPath: filePath,
    contentType: inferImageMimeType(filePath),
    cacheControl: "public, max-age=3600",
  });
}
