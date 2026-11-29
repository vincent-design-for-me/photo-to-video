import { NextResponse } from "next/server";
import { serveJobMediaResponse } from "@/lib/http/mediaResponse";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { inferImageMimeType } from "@/lib/media/mime";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; index: string }> }
) {
  const { id, index } = await context.params;
  const result = await requireOwnedJob(id);
  if (result.response) return result.response;
  const { job } = result;

  const sourceIndex = parseInt(index, 10);
  const source = job.sourceImages[sourceIndex];
  if (!source) return new NextResponse("Source image not found", { status: 404 });

  return serveJobMediaResponse({
    storageKeyOrPath: source.path,
    contentType: inferImageMimeType(source.path),
    cacheControl: "public, max-age=3600",
    notFoundMessage: "Source image not found",
  });
}
