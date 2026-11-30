import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { nextTimestampAfter } from "./stale";
import {
  JobAlreadyExistsError,
  type JobAsset,
  type JobPatch,
  type JobRepository,
  type VideoJob,
} from "./types";

const DEFAULT_DATA_DIR = path.join(process.cwd(), ".data", "jobs");

function isSafeJobId(jobId: string): boolean {
  return (
    jobId.length > 0 &&
    jobId !== "." &&
    jobId !== ".." &&
    !jobId.includes("/") &&
    !jobId.includes("\\") &&
    path.basename(jobId) === jobId
  );
}

/**
 * Local filesystem JSON persistence adapter for offline dev and tests.
 * Uses per-job in-process locks and atomic tmp-file renames.
 */
export function createLocalJobRepository(dataDir = DEFAULT_DATA_DIR): JobRepository {
  const localLocks = new Map<string, Promise<unknown>>();

  function withLocalJobLock<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
    const prev = localLocks.get(jobId) ?? Promise.resolve();
    const next = prev.then(fn);
    const cleanup = next.then(
      () => {
        if (localLocks.get(jobId) === cleanup) localLocks.delete(jobId);
      },
      () => {
        if (localLocks.get(jobId) === cleanup) localLocks.delete(jobId);
      }
    );
    localLocks.set(jobId, cleanup);
    return next;
  }

  async function getJob(jobId: string): Promise<VideoJob | null> {
    if (!isSafeJobId(jobId)) return null;
    try {
      const content = await readFile(path.join(dataDir, jobId, "job.json"), "utf8");
      return JSON.parse(content) as VideoJob;
    } catch {
      return null;
    }
  }

  async function writeJobFile(job: VideoJob): Promise<void> {
    await mkdir(job.rootDir, { recursive: true });
    const target = path.join(job.rootDir, "job.json");
    const tmp = `${target}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(job, null, 2));
    await rename(tmp, target);
  }

  return {
    async ensureJobDirs(jobId: string): Promise<string> {
      if (!isSafeJobId(jobId)) {
        throw new Error(`Invalid job id: ${jobId}`);
      }
      const rootDir = path.join(dataDir, jobId);
      await mkdir(path.join(rootDir, "source"), { recursive: true });
      await mkdir(path.join(rootDir, "generated"), { recursive: true });
      await mkdir(path.join(rootDir, "clips"), { recursive: true });
      await mkdir(path.join(rootDir, "work"), { recursive: true });
      return rootDir;
    },

    getJob,

    async insertJob(job: VideoJob): Promise<void> {
      if (!isSafeJobId(job.id)) {
        throw new Error(`Invalid job id: ${job.id}`);
      }
      return withLocalJobLock(job.id, async () => {
        const existing = await getJob(job.id);
        if (existing) {
          throw new JobAlreadyExistsError(job.id);
        }
        await writeJobFile(job);
      });
    },

    async mutateJob(
      jobId: string,
      updater: (current: VideoJob) => JobPatch | null
    ): Promise<VideoJob | null> {
      if (!isSafeJobId(jobId)) return null;
      return withLocalJobLock(jobId, async () => {
        const current = await getJob(jobId);
        if (!current) return null;
        const patch = updater(current);
        if (!patch) return current;

        const updated: VideoJob = {
          ...current,
          ...patch,
          updatedAt: nextTimestampAfter(current.updatedAt),
        };
        await writeJobFile(updated);
        return updated;
      });
    },

    async buildJobAsset(
      filePath: string,
      name: string,
      type: string,
      size?: number
    ): Promise<JobAsset> {
      const resolvedSize = size ?? (await stat(filePath)).size;
      return { name, path: filePath, size: resolvedSize, type };
    },

    async getJobsByUser(userId: string): Promise<VideoJob[]> {
      try {
        const dirs = await readdir(dataDir);
        const userJobs: VideoJob[] = [];
        for (const dir of dirs) {
          const job = await getJob(dir);
          if (job && job.userId === userId) userJobs.push(job);
        }
        return userJobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      } catch {
        return [];
      }
    },
  };
}

export const localJobRepository = createLocalJobRepository();
