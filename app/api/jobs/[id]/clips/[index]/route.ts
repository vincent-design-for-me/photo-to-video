import { NextResponse } from "next/server";
import { parseIndexParam, serveJobMediaResponse } from "@/lib/http/mediaResponse";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { inferVideoMimeType } from "@/lib/media/mime";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; index: string }> }
) {
  const { id, index } = await context.params;
  const clipIndex = parseIndexParam(index);
  const result = await requireOwnedJob(id);
  if (result.response) return result.response;
  const { job } = result;

  const clipPath = clipIndex === null ? undefined : job.generatedClips[clipIndex];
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
