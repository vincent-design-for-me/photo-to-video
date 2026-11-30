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
- **Status**: Done (`c0e9d8e`)
- **Changes**:
  - Removed legacy `supabase/` directory (6 files) and tracked build/OS/script-temp junk (`.DS_Store` x3, `tsconfig.tsbuildinfo`, `work/*`, `test-output.mp4`), adding `work/` and `test-output.mp4` to `.gitignore`.
  - Rewrote stale `README.md` to accurately reflect Cloudflare D1/R2, Drizzle ORM, Better Auth, Inngest, Novart/Kling/Gemini, and `npm run verify`; updated `CLAUDE.md`.
  - Built TypeScript AST architecture enforcer `scripts/check-architecture.ts` (`npm run check:arch`) and integrated into `test/architecture.test.ts` + `npm run verify`.
- **Verification**: `npm run verify` (`typecheck` + `lint:css` + `check:arch` 0 violations + 67/67 tests).

### Batch 10 — Round-2 Independent Review & Security / Data Integrity Hardening
- **Status**: Done (`a48883c`)
- **Changes**:
  - Replaced unsafe `writeJob` (`onConflictDoUpdate`) with atomic `insertJob` + typed `JobAlreadyExistsError`, and added duplicate-ID `409 Conflict` handling + flat-key, MIME, and 25 MB size validation in `POST /api/jobs` (`handleDirectUploadCreate`) so an existing job and its R2 objects cannot be overwritten or deleted.
  - Guarded both local and D1 job repositories against path traversal `jobId`s; eliminated unhandled rejection in `store.local.ts` `withLocalJobLock` cleanup.
  - Restricted `extensionForImage()` to an explicit safe image extension allowlist and extracted `sameOriginBearerHeaders()` in `lib/http/fetchWithRetry.ts` (preventing API key leakage / presigned-URL rejection in `nanoBanana.ts` and deduplicating `novartVideo.ts`).
  - Closed dot-segment open-redirect bypasses (`/.//evil.com`, `/..//evil.com`, control chars) in `lib/auth/paths.ts` and removed the unverified cookie-presence bounce from `/login`/`/signup` in `lib/auth/middleware.ts` (replacing with verified `authClient.getSession()` check so expired cookies never loop after a 401 redirect).
  - Fixed misplaced `.gallery-ba-slider` CSS rule accidentally nested inside `.clip-item` in `app/styles.css` (caught by adversarial diff review).
- **Verification**: `npm run verify` (`typecheck` + `lint:css` + `check:arch` 0 violations + 68/68 tests).

### Batch 11 — Pipeline State Machine, Streaming, Provider & Client Reliability
- **Status**: Done (`e53c028`)
- **Changes**:
  - Added canonical `failJobStep()` in `lib/jobs/store.ts`; deduplicated 3 frame-regen failure handlers, marked `render-0` `"failed"` on FFmpeg/upload error, and marked `video` steps `"failed"` on Inngest poll failures/timeouts.
  - Batched `judge-frame-*` in `lib/inngest/functions.ts` via `getPipelineConcurrencyConfig().judge`; protected `/approve` from stranding `"running"` jobs on review-decision write failures; fixed `ensureJobRunning` stale snapshot return.
  - Fixed `pollAsyncVideoTask` so terminal `"failed"` statuses and non-retryable 4xx `ProviderHttpError`s fail fast even when messages contain `"timeout"`/`"network"`, and eliminated trailing sleep after the final poll attempt.
  - Switched `lib/http/mediaResponse.ts` to Node `Readable.toWeb()` streaming with backpressure, forwarded `Cache-Control` on R2 redirects, added `cacheControl: "no-store"` on `/download`, and added strict `parseIndexParam()` across all `[index]` routes.
  - Fixed `formatErrorMessage()` fallback semantics and adopted it across API routes, providers, FFmpeg, and client hooks; defaulted `judgeFrame` to `getJudgeThreshold()`; pruned dead wrappers/props/CSS (`buildNanoBananaPrompt`, `downloadNovartVideo`, `AuthShell.mode`, unused landingData/CSS); isolated `pipeline-stability.test.ts` in `os.tmpdir()`.
  - Fixed client edge cases in `JobClient.tsx` (stale regen alignment, 401 redirect, regen/approve catch), `useUploadJob.ts` (MIME/size validation, ratio preservation), `WorkspaceRail.tsx`, `AuthenticatedHome.tsx`, `BeforeAfterSlider.tsx` (window listener unmount cleanup), and `LibraryClient.tsx` (clipboard catch, timer/overflow cleanup).
- **Verification**: `npm run verify` (`typecheck` + `lint:css` + `check:arch` 0 violations + 69/69 tests).

### Batch 12 — Transitive AST Guardrail Hardening, Docs Sync & Final Verification
- **Status**: Done (`fce9da8`)
- **Changes**:
  - Upgraded `scripts/check-architecture.ts` to 11 AST-verified rules: transitive `edge-runtime-safety` and transitive `client-bundle-safety` (automatically discovering all `"use client"` roots and checking against Node `builtinModules` + server-only modules), `store-boundary` (`app/` cannot bypass `lib/jobs/store.ts`), non-test `no-orphan-modules`, AST-based `env-config-ssot` (property, bracket, and destructured reads), and AST-based `no-duplicate-helper` covering both legacy and canonical helper names.
  - Added positive violation-detection test in `test/architecture.test.ts` proving the checker catches real regressions.
  - Synced `docs/architecture/{OVERVIEW,BACKLOG,ADR,PROGRESS}.md` with final metrics and Pending Confirmation items.

### Batch 13 — User-Approved Auth UI Alignment, Env-Driven Origins & Docs Archival
- **Status**: Done
- **Changes**:
  - Migrated `app/forgot-password/page.tsx` and `app/reset-password/page.tsx` onto canonical `AuthShell` + `AuthShell.module.css` (adding `.alert-success` token styles and password show/hide toggles), and pruned 119 lines of orphaned legacy auth CSS (`blob-*`, `blob-drift-*`, `auth-message*`) from `app/styles.css`.
  - Removed hardcoded `DEFAULT_TRUSTED_ORIGINS` from `lib/auth/server.ts`, deriving `baseURL` and `trustedOrigins` cleanly from `BETTER_AUTH_URL`, `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL`, `VERCEL_BRANCH_URL`, and `BETTER_AUTH_TRUSTED_ORIGINS`; documented in `.env.example` and added unit tests.
  - Archived historical docs (`supabase-vercel-deployment-guide.md`, `UIUX-higgsfield-proposal.md`, `2026-04-16-nano-banana-kling-automator.md`) into `docs/archive/` with an explanatory `README.md`.
  - Kept all ~84 MB root/public sample media untouched per user confirmation.

---

## Final Metrics (`refactor/architecture-governance`)
- **Tests**: **71 passing / 0 failing** (`npm test`) — up from 54 baseline (+17 tests covering D1/local stores, security, auth origins, media streaming, polling, architecture invariants)
- **Typecheck**: `npm run typecheck` — **0 errors**
- **Stylelint (`*.module.css`)**: `npm run lint:css` — **0 errors**
- **Architecture Enforcer (`npm run check:arch`)**: **11 AST rules, 0 violations**
- **Circular Dependencies**: **0** (down from 9)
- **Deep Relative Imports (`../../`) in `app/`**: **0** (down from 12 files / 38 statements)
- **Global CSS (`app/styles.css`)**: **1,668 lines** (down from 4,433 lines — **-2,765 dead lines removed**)
- **Orphaned Modules**: **0** (down from 3 dead components + dead exports)
- **Legacy Residue**: `supabase/` removed, tracked `.DS_Store`/`tsconfig.tsbuildinfo`/`work/*`/`test-output.mp4` removed, historical docs archived to `docs/archive/`, `README.md` & `CLAUDE.md` synced
- **Next.js Production Build (`npm run build`)**: Passing cleanly
