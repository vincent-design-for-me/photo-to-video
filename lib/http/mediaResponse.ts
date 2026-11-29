import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { isR2Configured } from "../cloudflare/config";
import { getSignedUrl } from "../jobs/storage";

export type ByteRange = {
  start: number;
  end: number;
};

/**
 * Strictly parse a non-negative integer route segment (e.g. `[index]`).
 * Rejects partial numeric strings like `"0abc"` or negative numbers.
 */
export function parseIndexParam(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Parse a single RFC 9110 `bytes=...` Range header against a known file size.
 * Returns `"invalid"` for malformed or unsatisfiable ranges (HTTP 416).
 */
export function parseByteRange(rangeHeader: string, totalBytes: number): ByteRange | "invalid" {
  if (!Number.isInteger(totalBytes) || totalBytes <= 0) {
    return "invalid";
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return "invalid";

  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return "invalid";

  // Suffix range: bytes=-500 (last 500 bytes)
  if (!startStr) {
    const suffixLength = Number(endStr);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return "invalid";
    const start = Math.max(0, totalBytes - suffixLength);
    return { start, end: totalBytes - 1 };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalBytes) {
    return "invalid";
  }

  if (!endStr) {
    return { start, end: totalBytes - 1 };
  }

  const end = Math.min(totalBytes - 1, Number(endStr));
  if (!Number.isSafeInteger(end) || end < start) {
    return "invalid";
  }

  return { start, end };
}

function fileStreamToWebReadable(filePath: string, range?: ByteRange): ReadableStream<Uint8Array> {
  const stream = range
    ? createReadStream(filePath, { start: range.start, end: range.end })
    : createReadStream(filePath);
  return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
}

export type ServeJobMediaOptions = {
  storageKeyOrPath: string;
  contentType: string;
  request?: Request;
  cacheControl?: string;
  downloadFilename?: string;
  supportRange?: boolean;
  notFoundMessage?: string;
};

/**
 * Canonical media responder for job assets (sources, frames, clips, final MP4):
 * - In R2 cloud mode: redirects to a presigned R2 URL.
 * - In local mode: serves from disk with ENOENT -> 404 and optional validated HTTP Range streaming.
 */
export async function serveJobMediaResponse(
  options: ServeJobMediaOptions
): Promise<NextResponse> {
  const {
    storageKeyOrPath,
    contentType,
    request,
    cacheControl,
    downloadFilename,
    supportRange = false,
    notFoundMessage = "Asset not found",
  } = options;

  if (isR2Configured()) {
    const url = await getSignedUrl(
      storageKeyOrPath,
      3600,
      downloadFilename ? { download: downloadFilename } : undefined
    );
    return NextResponse.redirect(url, {
      headers: {
        "Cache-Control": cacheControl ?? "private, no-store",
      },
    });
  }

  let fileSize: number;
  try {
    const info = await stat(storageKeyOrPath);
    if (!info.isFile()) {
      return new NextResponse(notFoundMessage, { status: 404 });
    }
    fileSize = info.size;
  } catch {
    return new NextResponse(notFoundMessage, { status: 404 });
  }

  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    ...(cacheControl ? { "Cache-Control": cacheControl } : {}),
    ...(downloadFilename
      ? { "Content-Disposition": `attachment; filename="${downloadFilename.replaceAll('"', "")}"` }
      : {}),
  };

  if (supportRange) {
    const rangeHeader = request?.headers.get("range");
    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, fileSize);
      if (parsed === "invalid") {
        return new NextResponse("Range Not Satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${fileSize}` },
        });
      }
      const chunkSize = parsed.end - parsed.start + 1;
      return new NextResponse(fileStreamToWebReadable(storageKeyOrPath, parsed), {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${parsed.start}-${parsed.end}/${fileSize}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(chunkSize),
        },
      });
    }

    return new NextResponse(fileStreamToWebReadable(storageKeyOrPath), {
      headers: {
        ...baseHeaders,
        "Accept-Ranges": "bytes",
        "Content-Length": String(fileSize),
      },
    });
  }

  return new NextResponse(fileStreamToWebReadable(storageKeyOrPath), {
    headers: {
      ...baseHeaders,
      "Content-Length": String(fileSize),
    },
  });
}
