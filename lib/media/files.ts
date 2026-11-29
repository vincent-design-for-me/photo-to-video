import { access, readFile } from "node:fs/promises";
import { inferImageMimeType } from "./mime";

export async function readImageAsDataUri(filePath: string): Promise<string> {
  const data = await readFile(filePath);
  return `data:${inferImageMimeType(filePath)};base64,${data.toString("base64")}`;
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
