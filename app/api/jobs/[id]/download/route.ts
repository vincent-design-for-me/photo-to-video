import { NextResponse } from "next/server";
import { serveJobMediaResponse } from "@/lib/http/mediaResponse";
import { requireOwnedJob } from "@/lib/jobs/ownership";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const result = await requireOwnedJob(id);
  if (result.response) return result.response;
  const { job } = result;
  if (!job.finalVideoPath) return new NextResponse("Final video not ready", { status: 404 });

  const urlObj = new URL(request.url);
  const asAttachment = urlObj.searchParams.get("download") === "1";

  return serveJobMediaResponse({
    storageKeyOrPath: job.finalVideoPath,
    contentType: "video/mp4",
    request,
    cacheControl: "no-store",
    supportRange: !asAttachment,
    downloadFilename: asAttachment ? `interior-video-${id}.mp4` : undefined,
    notFoundMessage: "Final video not ready",
  });
}
