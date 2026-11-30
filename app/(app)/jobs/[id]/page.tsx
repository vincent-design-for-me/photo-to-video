import { notFound, redirect } from "next/navigation";
import JobClient from "./JobClient";
import { buildLoginHref } from "@/lib/auth/paths";
import { requireOwnedJob } from "@/lib/jobs/ownership";
import { toJobDetailPayload } from "@/lib/jobs/types";
import { getJudgeLLMConfig } from "@/lib/providers/llmConfig";

export default async function JobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ runError?: string }>;
}) {
  const { id } = await params;
  const { runError } = await searchParams;
  const result = await requireOwnedJob(id);
  if (result.response) {
    if (result.response.status === 401) {
      redirect(buildLoginHref(`/jobs/${id}`));
    }
    if (result.response.status === 404) {
      notFound();
    }
    throw new Error(await result.response.text());
  }

  const initialJob = toJobDetailPayload(result.job, Boolean(getJudgeLLMConfig()));
  return <JobClient id={id} initialError={runError} initialJob={initialJob} />;
}
