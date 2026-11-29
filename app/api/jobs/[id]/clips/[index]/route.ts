import { NextResponse } from "next/server";
import { serveJobMediaResponse } from "@/lib/http/mediaResponse";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { inferVideoMimeType } from "@/lib/media/mime";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; index: string }> }
) {
  const { id, index } = await context.params;
  const result = await requireOwnedJob(id);
  if (result.response) return result.response;
  const { job } = result;

  const clipIndex = parseInt(index, 10);
  const clipPath = job.generatedClips[clipIndex];
  if (!clipPath) return new NextResponse("Clip not found", { status: 404 });

  return serveJobMediaResponse({
    storageKeyOrPath: clipPath,
    contentType: inferVideoMimeType(clipPath),
    request,
    cacheControl: "no-store",
    supportRange: true,
    notFoundMessage: "Clip file not found",
  });
}
