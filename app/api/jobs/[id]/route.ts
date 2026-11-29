import { NextResponse } from "next/server";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { toJobDetailPayload } from "@/lib/jobs/types";
import { getJudgeLLMConfig } from "@/lib/providers/geminiCompat";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const result = await requireOwnedJob(id);
  if (result.response) {
    return result.response;
  }
  return NextResponse.json(toJobDetailPayload(result.job, Boolean(getJudgeLLMConfig())));
}
