# Architecture Governance Progress Log

## Baseline Metrics (`main` @ `ef8adbf`)
- **Tests**: 54 passing / 0 failing (`npm test`)
- **Typecheck**: `npx tsc --noEmit` passing (`package.json` lacked `typecheck` script)
- **Stylelint (`*.module.css`)**: 0 errors
- **Next.js Build**: Passing (15.6s)
- **Circular Dependencies**: **9 cycles** across `lib/jobs/` and `lib/db/`
- **Deep Relative Imports (`../../../`) in `app/`**: **12 files** (38 import statements)
- **Orphaned Components**: `UploadCard.tsx`, `ControlRow.tsx`, `MouseParticles.tsx`
- **Global CSS (`app/styles.css`)**: 4,432 lines (~2,200+ dead legacy lines)
- **Workflow File (`lib/jobs/workflow.ts`)**: 779 lines (duplicated phase vs step logic)
- **Job Store (`store.d1.ts` + `store.local.ts`)**: 749 lines combined (~240 lines copy-pasted domain logic)
- **Video Providers (`kling.ts` + `klingSkill.ts` + `novartVideo.ts`)**: 1,337 lines combined (3 duplicated pollers & downloaders)
- **Legacy Residue**: `supabase/` directory (6 files), tracked `.DS_Store` (3), `tsconfig.tsbuildinfo`, `work/*` (3), `test-output.mp4`, stale Supabase `README.md`

---

## Batch Execution Ledger

### Batch 0 — Baseline Governance Docs & `typecheck` Script
- **Status**: Done (`cd8f60d`)
- **Changes**: Added `docs/architecture/{OVERVIEW,BACKLOG,ADR,PROGRESS}.md`; added `"typecheck": "tsc --noEmit"` to `package.json`.
- **Verification**: `npm run typecheck`, `npm test` (54/54).

### Batch 1 — Pure Domain Leaf (`lib/jobs/types.ts`), Cycle Elimination & Canonical Job DTOs
- **Status**: Done (`eb5ec45`)
- **Changes**:
  - Turned `lib/jobs/types.ts` into a 0-import pure leaf owning `WorkflowConfig`, `FrameJudgement`, `JobPatch`, `ClaimExecutionOptions`, `ClaimResult`, `PublicVideoJob`, `JobDetailPayload`, `toPublicJob`, `toJobDetailPayload`.
  - Eliminated all **9 circular dependencies** across `lib/jobs/` and `lib/db/`.
  - Removed duplicated `sanitizeJob` in API routes & `JobPage`, and duplicated job DTO types in `JobClient.tsx` and `workspace/types.ts`.
  - Exported `MAX_JOB_IMAGES = 6` in `lib/jobs/config.ts`.
- **Verification**: `npm run typecheck`, `npm test` (55/55), AST cycle check = **0 cycles**.

### Batch 2 — Centralized Env Config, Media Primitives, LLM Config Split & Concurrency
- **Status**: Done (`161e59c`)
- **Changes**:
  - Created `lib/config/env.ts` unifying preview-fallback checks (5 copies), concurrency, video polling, stale thresholds, judge threshold, and boolean/int env parsers.
  - Created `lib/media/mime.ts` + `lib/media/files.ts` unifying MIME inference, image extensions, upload limits, and data-URI reading.
  - Split OpenAI-compatible `getLLMConfig` / `getJudgeLLMConfig` out of `lib/providers/geminiCompat.ts` into `lib/providers/llmConfig.ts` and migrated all callers.
  - Moved `runWithConcurrency` into browser-safe `lib/async/concurrency.ts` and replaced inline worker pool in `useUploadJob.ts`.
  - Added `lib/observability/errors.ts` (`formatErrorMessage`).
- **Verification**: `npm run typecheck`, `npm test` (57/57).

### Batch 3 — Auth Security Hardening & Edge Cookie SSOT
- **Status**: Done (`7562832`)
- **Changes**:
  - Extracted Edge-safe `lib/auth/cookies.ts` (`SESSION_COOKIE_NAMES`, exact-boundary `hasSessionCookieHeader`) shared by `lib/auth/middleware.ts` and `lib/auth/session.ts`.
  - Added `sanitizeNextPath()` in `lib/auth/paths.ts` closing open-redirect vulnerabilities in `app/auth/callback/route.ts`, `app/login/page.tsx`, and `buildLoginHref`.
  - Updated `app/(app)/jobs/[id]/page.tsx` to redirect to login on 401 instead of throwing 500.
  - Routed Resend password-reset requests in `lib/auth/server.ts` through `fetchWithRetry`.
- **Verification**: `npm run typecheck`, `npm test` (59/59).

### Batch 4 — Job Store Domain/Repository Separation & D1/Drizzle Deduplication
- **Status**: Done (`b528878`)
- **Changes**:
  - Defined narrow `JobRepository` adapter contract in `lib/jobs/types.ts` and monotonic `nextTimestampAfter` in `lib/jobs/stale.ts`.
  - Lifted all domain state-machine logic (`computeOutputDimensions`, `createJob`, `claimJobExecution`, `claimFrameRegeneration`, `updateJobStep`) into ONE canonical `createJobStore()` in `lib/jobs/store.ts`; reduced `store.d1.ts` (435 → 181 lines) and `store.local.ts` (314 → 104 lines) to pure persistence adapters.
  - Deduplicated `D1HttpDatabase.queryOne`/`queryRaw` via private `#postD1()` and replaced duplicated cache-key string in `lib/db/index.ts` with a `WeakMap<D1HttpDatabase, AppDb>`.
  - Added full D1 store lifecycle + `computeOutputDimensions` tests.
- **Verification**: `npm run typecheck`, `npm test` (61/61).

### Batch 5 — Video Providers, Async Polling & Downloader Unification
- **Status**: Done (`ec25407`)
- **Changes**:
  - Created `lib/providers/videoCommon.ts` with canonical `VideoClipInput`, `ProviderSubmissionResult`, `VideoTaskStatus`, `ProviderHttpError`, `pollAsyncVideoTask()`, `downloadRemoteVideo()`, `createPlaceholderClipOrThrow()`, and `getNested()`/`findString()`.
  - Unified `kling.ts`, `klingSkill.ts`, and `novartVideo.ts` so every provider delegates polling, downloading, fallback placeholder creation, and JSON path lookup to `videoCommon.ts` (net -151 lines across video providers, single polling engine).
  - Updated `extractNanoBananaPrompt` in `lib/providers/nanoBanana.ts` to match the 4-section LLM output format first.
- **Verification**: `npm run typecheck`, `npm test` (63/63).

### Batch 6 — Job Workflow Phase Deduplication & CLI Resume Modernization
- **Status**: Done (`8d4cfa9`)
- **Changes**:
  - Unified `lib/jobs/workflow.ts` (779 → 634 lines) around shared internal primitives (`withJobWorkDir`, `persistArtifact`, `recordGeneratedFrame`, `recordGeneratedClip`, `executeFrameGenerationInWorkDir`, `renderAndCompleteVideoInWorkDir`) so `runImagePhase`/`runVideoPhase` and Inngest durable steps share one canonical implementation.
  - Fixed prompt-step vs image-step failure attribution bug in frame generation; exported canonical `areAllFramesComplete()` (reused by `/api/jobs/[id]/run` and `scripts/resume-job.ts`).
  - Removed dead `runWorkflow` export and replaced 118-line `scripts/resume-job.ts` with a 36-line typed wrapper over `runImagePhase`/`runVideoPhase`.
- **Verification**: `npm run typecheck`, `npm test` (64/64).

### Batch 7 — API Media Response Unification & `@/` Import Normalization
- **Status**: Done (`39f550d`)
- **Changes**:
  - Created `lib/http/mediaResponse.ts` (`parseByteRange`, `serveJobMediaResponse`) unifying R2 signed redirect, ENOENT -> 404 handling, and RFC-validated byte-range streaming with 416 responses.
  - Refactored all 5 media routes (`assets`, `clips`, `download`, `frames`, `sources`) to delegate to `serveJobMediaResponse` + `inferImageMimeType`/`inferVideoMimeType`.
  - Aligned multipart upload validation in `app/api/jobs/route.ts` with `ALLOWED_UPLOAD_MIME_TYPES` & `MAX_UPLOAD_BYTES`.
  - Eliminated all 12 deep relative import files (`../../../...`) across `app/api/` in favor of `@/`.
- **Verification**: `npm run typecheck`, `npm test` (66/66), 0 `../../` imports in `app/`.

### Batch 8 — UI Component Consolidation, Leak Fixes & Dead CSS Removal
- **Status**: Done (`1df53a9`)
- **Changes**:
  - Created canonical `app/components/BeforeAfterSlider.tsx` (replacing `GallerySlider.tsx` + inline copy in `JobClient.tsx`), `app/components/BrandMark.tsx` (replacing duplicates in `AuthShell.tsx` & `LandingPage.tsx`), and `app/components/MouseParticles.tsx` (replacing orphaned copy + inline DOM effect in `JobClient.tsx`, adding timer cleanup).
  - Deduplicated the "Past uploads" popover inside `WorkspaceRail.tsx` via `ReuseAssetsPopover`.
  - Fixed ObjectURL unmount leak in `useUploadJob.ts` and optimistic-refresh timer cleanup in `AuthenticatedHome.tsx`.
  - Deleted dead legacy files `UploadCard.tsx`, `ControlRow.tsx`, `GallerySlider.tsx`, old `home/MouseParticles.tsx`, and dead `uploadConfig.ts` exports (`STYLE_OPTIONS`, `photoCountLabel`).
  - Pruned **2,642 lines** of AST-verified dead CSS from `app/styles.css` (4,433 → 1,791 lines) with zero live rules affected.
- **Verification**: `npm run typecheck`, `npm run lint:css`, `npm test` (66/66), `npm run build`.

### Batch 9 — Repo Hygiene, Documentation Alignment & Enforceable AST Architecture Guardrails
- **Status**: Done
- **Changes**:
  - Removed legacy `supabase/` directory (6 files) and tracked build/OS/script-temp junk (`.DS_Store` x3, `tsconfig.tsbuildinfo`, `work/*`, `test-output.mp4`), adding `work/` and `test-output.mp4` to `.gitignore`.
  - Rewrote stale `README.md` to accurately reflect Cloudflare D1/R2, Drizzle ORM, Better Auth, Inngest, Novart/Kling/Gemini, and `npm run verify`; updated `CLAUDE.md`.
  - Built TypeScript AST architecture enforcer `scripts/check-architecture.ts` (`npm run check:arch`) and integrated into `test/architecture.test.ts` + `npm run verify`, enforcing 10 invariants (0 cycles, pure leaf types, layer direction, Edge-runtime safety, browser-safe lib primitives, `@/` imports in `app/`, centralized env config SSOT, 0 Supabase residue, 0 orphan modules, 0 duplicate helpers).
- **Verification**: `npm run verify` (`typecheck` + `lint:css` + `check:arch` 0 violations + 67/67 tests).
