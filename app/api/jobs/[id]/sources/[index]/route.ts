import { NextResponse } from "next/server";
import { parseIndexParam, serveJobMediaResponse } from "@/lib/http/mediaResponse";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { inferImageMimeType } from "@/lib/media/mime";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; index: string }> }
) {
  const { id, index } = await context.params;
  const sourceIndex = parseIndexParam(index);
  const result = await requireOwnedJob(id);
  if (result.response) return result.response;
  const { job } = result;

  const source = sourceIndex === null ? undefined : job.sourceImages[sourceIndex];
  if (!source) return new NextResponse("Source image not found", { status: 404 });

  return serveJobMediaResponse({
    storageKeyOrPath: source.path,
    contentType: inferImageMimeType(source.path),
    cacheControl: "public, max-age=3600",
    notFoundMessage: "Source image not found",
  });
}
