/**
 * Pure domain types and public DTO presenters for VideoJob.
 * Keep this file a zero-import leaf module so DB schemas, stores, workflows,
 * API routes, and client components can all depend on it without cycles.
 */

export type WorkflowConfig = {
  aspectRatio: string;
  clipSeconds: number;
  maxImages: number;
  outputWidth: number;
  outputHeight: number;
  videoModel: string;
  resolution: string;
  nativeAudio: boolean;
  audioSync: boolean;
  styleId: string;
  style: string;
  motion: string;
};

/**
 * Structural-consistency verdict for a single before/after pair.
 * Scores whether the AI-restyled image preserved the room's geometry and perspective.
 */
export type FrameJudgement = {
  /** 0-100 overall structural fidelity (100 = geometry perfectly preserved). */
  consistencyScore: number;
  /** 0-100 sub-scores, surfaced for threshold calibration during testing. */
  geometryPreserved: number;
  perspectivePreserved: number;
  /** Concrete structural problems; empty when none found. */
  flaggedIssues: string[];
  /** One or two sentences of human-readable reasoning. */
  rationale: string;
  /** consistencyScore >= threshold. */
  passed: boolean;
  /** Threshold used to compute `passed`. */
  threshold: number;
};

/** A frame's structural-consistency verdict, plus when it was produced. */
export type StoredFrameJudgement = FrameJudgement & { judgedAt: string };

/**
 * One human review action, logged so we can later calibrate the score threshold
 * and validate the judge against real reviewer decisions.
 */
export type ReviewDecision = {
  frameIndex: number;
  decision: "kept" | "regenerated";
  /** The judge's score at decision time, or null if it had not scored yet. */
  score: number | null;
  passed: boolean | null;
  at: string;
  /** Present for "regenerated": the edit text the reviewer supplied. */
  appendText?: string;
};

export type JobStatus = "queued" | "running" | "awaiting_review" | "complete" | "failed";
export type StepStatus = "queued" | "running" | "complete" | "failed";
export type StepKind = "prompt" | "image" | "video" | "render";

export type JobAsset = {
  name: string;
  path: string;
  size: number;
  type: string;
};

export type JobStep = {
  id: string;
  kind: StepKind;
  index: number;
  label: string;
  status: StepStatus;
  outputPath?: string;
  updatedAt?: string;
};

export type VideoJob = {
  id: string;
  userId?: string;
  status: JobStatus;
  rootDir: string;
  createdAt: string;
  updatedAt: string;
  sourceImages: JobAsset[];
  generatedFrames: string[];
  /** Per-frame structural-consistency verdicts, parallel to generatedFrames. */
  frameJudgements?: (StoredFrameJudgement | null)[];
  /** Append-only log of reviewer keep/regenerate decisions. */
  reviewDecisions?: ReviewDecision[];
  framePrompts?: string[];
  userEditRequests?: string[];
  generatedClips: string[];
  finalVideoPath?: string;
  error?: string;
  config: WorkflowConfig;
  steps: JobStep[];
};

/** Client-safe representation of a job with server-internal filesystem paths removed. */
export type PublicVideoJob = Omit<VideoJob, "rootDir">;

/** Payload returned by `/api/jobs/[id]` and seeded into `JobClient` on SSR. */
export type JobDetailPayload = PublicVideoJob & {
  judgeEnabled: boolean;
};

export type JobPatch = Partial<
  Pick<
    VideoJob,
    | "status"
    | "config"
    | "sourceImages"
    | "generatedFrames"
    | "frameJudgements"
    | "reviewDecisions"
    | "framePrompts"
    | "userEditRequests"
    | "generatedClips"
    | "finalVideoPath"
    | "error"
    | "steps"
  >
>;

export type ClaimExecutionOptions = {
  allowedStatuses: JobStatus[];
  allowStaleRunning?: boolean;
  staleAfterMs?: number;
  requireNoActiveFrameRegen?: boolean;
};

export type ClaimResult = {
  claimed: boolean;
  job: VideoJob | null;
  reason?: string;
};

export class JobAlreadyExistsError extends Error {
  readonly jobId: string;

  constructor(jobId: string) {
    super(`Job ${jobId} already exists`);
    this.name = "JobAlreadyExistsError";
    this.jobId = jobId;
  }
}

/**
 * Narrow persistence adapter implemented by Cloudflare D1 (`store.d1.ts`)
 * and local filesystem JSON storage (`store.local.ts`). All job construction
 * and state-machine rules live once in `lib/jobs/store.ts`.
 */
export type JobRepository = {
  ensureJobDirs(jobId: string): Promise<string>;
  getJob(jobId: string): Promise<VideoJob | null>;
  insertJob(job: VideoJob): Promise<void>;
  mutateJob(
    jobId: string,
    updater: (current: VideoJob) => JobPatch | null
  ): Promise<VideoJob | null>;
  buildJobAsset(filePath: string, name: string, type: string, size?: number): Promise<JobAsset>;
  getJobsByUser(userId: string): Promise<VideoJob[]>;
};

/** Strip internal `rootDir` before sending a job to the browser or API consumer. */
export function toPublicJob(job: VideoJob): PublicVideoJob {
  const { rootDir: _rootDir, ...publicJob } = job;
  return publicJob;
}

/** Build the canonical `/api/jobs/[id]` and SSR `JobClient` payload. */
export function toJobDetailPayload(job: VideoJob, judgeEnabled: boolean): JobDetailPayload {
  return {
    ...toPublicJob(job),
    judgeEnabled,
  };
}
