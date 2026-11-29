import { mkdir } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { getDb, jobs, type AppDb, type JobRow, type NewJobRow } from "../db";
import { DEFAULT_WORKFLOW_CONFIG } from "./config";
import { nextTimestampAfter } from "./stale";
import type { JobAsset, JobPatch, JobRepository, VideoJob } from "./types";

const TMP_DIR = "/tmp";
const MAX_CAS_RETRIES = 6;

async function ensureJobDirsInRoot(rootDir: string): Promise<string> {
  await mkdir(path.join(rootDir, "source"), { recursive: true });
  await mkdir(path.join(rootDir, "generated"), { recursive: true });
  await mkdir(path.join(rootDir, "clips"), { recursive: true });
  await mkdir(path.join(rootDir, "work"), { recursive: true });
  return rootDir;
}

function patchToDrizzleSet(patch: JobPatch, updatedAt: string): Partial<NewJobRow> {
  const setValues: Partial<NewJobRow> = { updatedAt };

  if ("status" in patch) setValues.status = patch.status;
  if ("config" in patch) setValues.config = patch.config;
  if ("sourceImages" in patch) setValues.sourceImages = patch.sourceImages;
  if ("generatedFrames" in patch) setValues.generatedFrames = patch.generatedFrames;
  if ("frameJudgements" in patch) setValues.frameJudgements = patch.frameJudgements ?? null;
  if ("reviewDecisions" in patch) setValues.reviewDecisions = patch.reviewDecisions ?? null;
  if ("framePrompts" in patch) setValues.framePrompts = patch.framePrompts ?? null;
  if ("userEditRequests" in patch) setValues.userEditRequests = patch.userEditRequests ?? null;
  if ("generatedClips" in patch) setValues.generatedClips = patch.generatedClips;
  if ("finalVideoPath" in patch) setValues.finalVideoPath = patch.finalVideoPath ?? null;
  if ("error" in patch) setValues.error = patch.error ?? null;
  if ("steps" in patch) setValues.steps = patch.steps;

  return setValues;
}

export function rowToJob(row: JobRow): VideoJob {
  return {
    id: row.id,
    userId: row.userId ?? undefined,
    rootDir: path.join(TMP_DIR, row.id),
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    config: row.config ?? DEFAULT_WORKFLOW_CONFIG,
    sourceImages: row.sourceImages ?? [],
    generatedFrames: row.generatedFrames ?? [],
    frameJudgements: row.frameJudgements ?? undefined,
    reviewDecisions: row.reviewDecisions ?? undefined,
    framePrompts: row.framePrompts ?? undefined,
    userEditRequests: row.userEditRequests ?? undefined,
    generatedClips: row.generatedClips ?? [],
    finalVideoPath: row.finalVideoPath ?? undefined,
    error: row.error ?? undefined,
    steps: row.steps ?? [],
  };
}

/**
 * Cloudflare D1 / Drizzle persistence adapter for `VideoJob`.
 * Supports optimistic CAS mutations on `updated_at` across serverless instances.
 */
export function createD1JobRepository(resolveDb: () => AppDb = getDb): JobRepository {
  async function getJob(jobId: string): Promise<VideoJob | null> {
    const db = resolveDb();
    const row = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1).get();
    return row ? rowToJob(row) : null;
  }

  return {
    async ensureJobDirs(jobId: string): Promise<string> {
      return ensureJobDirsInRoot(path.join(TMP_DIR, jobId));
    },

    getJob,

    async writeJob(job: VideoJob): Promise<void> {
      const db = resolveDb();
      const values: NewJobRow = {
        id: job.id,
        userId: job.userId ?? null,
        status: job.status,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        config: job.config,
        sourceImages: job.sourceImages,
        generatedFrames: job.generatedFrames,
        frameJudgements: job.frameJudgements ?? null,
        reviewDecisions: job.reviewDecisions ?? null,
        framePrompts: job.framePrompts ?? null,
        userEditRequests: job.userEditRequests ?? null,
        generatedClips: job.generatedClips,
        finalVideoPath: job.finalVideoPath ?? null,
        error: job.error ?? null,
        steps: job.steps,
      };

      await db
        .insert(jobs)
        .values(values)
        .onConflictDoUpdate({
          target: jobs.id,
          set: {
            userId: values.userId,
            status: values.status,
            updatedAt: values.updatedAt,
            config: values.config,
            sourceImages: values.sourceImages,
            generatedFrames: values.generatedFrames,
            frameJudgements: values.frameJudgements,
            reviewDecisions: values.reviewDecisions,
            framePrompts: values.framePrompts,
            userEditRequests: values.userEditRequests,
            generatedClips: values.generatedClips,
            finalVideoPath: values.finalVideoPath,
            error: values.error,
            steps: values.steps,
          },
        })
        .run();
    },

    async mutateJob(
      jobId: string,
      updater: (current: VideoJob) => JobPatch | null
    ): Promise<VideoJob | null> {
      const db = resolveDb();

      for (let attempt = 1; attempt <= MAX_CAS_RETRIES; attempt += 1) {
        const current = await getJob(jobId);
        if (!current) return null;

        const patch = updater(current);
        if (!patch) return current;

        const now = nextTimestampAfter(current.updatedAt);
        const setValues = patchToDrizzleSet(patch, now);

        const updatedRows = await db
          .update(jobs)
          .set(setValues)
          .where(and(eq(jobs.id, jobId), eq(jobs.updatedAt, current.updatedAt)))
          .returning()
          .all();

        const updatedRow = updatedRows[0];
        if (updatedRow) {
          return rowToJob(updatedRow);
        }

        await new Promise((resolve) => setTimeout(resolve, 20 + Math.floor(Math.random() * 40)));
      }

      throw new Error(`Concurrent update conflict on job ${jobId} after ${MAX_CAS_RETRIES} retries`);
    },

    async buildJobAsset(
      filePath: string,
      name: string,
      type: string,
      size = 0
    ): Promise<JobAsset> {
      return { name, path: filePath, size, type };
    },

    async getJobsByUser(userId: string): Promise<VideoJob[]> {
      const db = resolveDb();
      const rows = await db
        .select()
        .from(jobs)
        .where(eq(jobs.userId, userId))
        .orderBy(desc(jobs.createdAt))
        .all();
      return rows.map(rowToJob);
    },
  };
}

export const d1JobRepository = createD1JobRepository();
