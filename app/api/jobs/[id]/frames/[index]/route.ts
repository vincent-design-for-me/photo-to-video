import { NextResponse } from "next/server";
import { parseIndexParam, serveJobMediaResponse } from "@/lib/http/mediaResponse";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { inferImageMimeType } from "@/lib/media/mime";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; index: string }> }
) {
  const { id, index } = await context.params;
  const frameIndex = parseIndexParam(index);
  const result = await requireOwnedJob(id);
  if (result.response) return result.response;
  const { job } = result;

  const framePath = frameIndex === null ? undefined : job.generatedFrames[frameIndex];
  if (!framePath) return new NextResponse("Frame not found", { status: 404 });

  return serveJobMediaResponse({
    storageKeyOrPath: framePath,
    contentType: inferImageMimeType(framePath),
    cacheControl: "no-store",
    notFoundMessage: "Frame not found",
  });
}
