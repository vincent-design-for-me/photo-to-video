import type { PublicVideoJob } from "@/lib/jobs/types";

export type WorkspaceJobSummary = PublicVideoJob & {
  /** True only for the instant optimistic card right after submit before first poll returns. */
  optimistic?: boolean;
};

export type ReusableAsset = {
  id: string;
  url: string;
  name: string;
  jobStyle: string;
};
