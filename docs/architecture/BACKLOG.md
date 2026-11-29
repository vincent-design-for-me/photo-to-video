# Architecture Governance Backlog & Duplicate Inventory

> Single source of truth for duplicate implementations, optimization tasks, and items pending product/human confirmation.

## 1. Duplicate Implementation Inventory

| ID | Semantic Concept | Parallel / Duplicate Implementations (Baseline) | Canonical Target | Status |
|---|---|---|---|---|
| DUP-01 | Job DTO & step types | `lib/jobs/types.ts`, `JobClient.tsx` (`JobPayload`/`JobStep`/`FrameJudgement`), `workspace/types.ts` (`WorkspaceJobSummary`/`WorkspaceJobStep`) | `lib/jobs/types.ts` (`PublicVideoJob`, `JobDetailPayload`, `JobStep`, `StoredFrameJudgement`) | Done (Batch 1) |
| DUP-02 | Job sanitization (`rootDir` stripping) | `app/api/jobs/route.ts`, `app/api/jobs/[id]/route.ts`, `app/(app)/jobs/[id]/page.tsx` | `toPublicJob` / `toJobDetailPayload` in `lib/jobs/types.ts` | Done (Batch 1) |
| DUP-03 | Preview fallback flag | `kling.ts`, `klingSkill.ts`, `novartVideo.ts`, `nanoBanana.ts`, `ffmpeg.ts` (5 copies, subtle drift in `ffmpeg.ts`) | `isPreviewFallbackAllowed()` in `lib/config/env.ts` | Done (Batch 2) |
| DUP-04 | Runtime env parsing (concurrency, polling, stale ms, judge threshold, boolean flags) | Scattered across 14 files (`inngest/functions.ts`, `workflow.ts`, `store.d1.ts`, `store.local.ts`, `kling*.ts`, `novartVideo.ts`, `judging.ts`, `ffmpeg.ts`) | `lib/config/env.ts` | Done (Batch 2) |
| DUP-05 | Image MIME, file extension, and data-URI encoding | `judgeFrame.ts`, `nanoBanana.ts`, `novartVideo.ts`, `api/jobs/route.ts`, `api/jobs/upload-urls/route.ts`, `api/jobs/[id]/assets|frames|sources` (8 copies) | `lib/media/mime.ts` (+ `lib/media/files.ts` for Node FS) | Done (Batch 2 + 7) |
| DUP-06 | Max images constant (`6`) | `lib/jobs/config.ts`, `lib/video/timeline.ts`, `api/jobs/route.ts`, `api/jobs/upload-urls/route.ts`, `app/components/home/uploadConfig.ts` | `MAX_JOB_IMAGES` in `lib/jobs/config.ts` | Done (Batch 2) |
| DUP-07 | Bounded async worker pool | `runWithConcurrency` (`lib/http/fetchWithRetry.ts`) vs inline loop in `useUploadJob.ts` | `lib/async/concurrency.ts` | Done (Batch 2) |
| DUP-08 | Session cookie names | `lib/auth/middleware.ts` & `lib/auth/session.ts` | `lib/auth/cookies.ts` (Edge-safe) | Done (Batch 3) |
| DUP-09 | Job store domain logic (`createJob`, `claimJobExecution`, `claimFrameRegeneration`, `updateJobStep`, `computeOutputDimensions`) | Copy-pasted verbatim across `lib/jobs/store.d1.ts` and `lib/jobs/store.local.ts` (~240 duplicated lines) | `lib/jobs/store.ts` (`createJobStore(repo)`) + thin persistence adapters | Done (Batch 4) |
| DUP-10 | D1 REST POST & cache key logic | `D1HttpDatabase.queryOne` vs `queryRaw` (`lib/cloudflare/d1.ts`); cache key duplicated in `lib/db/index.ts` | Private `#postD1()` + `WeakMap` cache on `D1HttpDatabase` instance | Done (Batch 4) |
| DUP-11 | Video provider polling loop, downloader, JSON path lookup & types | `kling.ts`, `klingSkill.ts`, `novartVideo.ts` (3 polling loops, 3 downloaders, 3 type sets, 2 `findString` copies) | `lib/providers/videoCommon.ts` (`pollAsyncVideoTask`, `downloadRemoteVideo`, `findString`, shared types) | Done (Batch 5) |
| DUP-12 | Workflow image/video phase execution | `runImagePhase` vs `processSingleImageFrame` and `runVideoPhase` vs `submitClipGenerationStep`/`finalizeClipDownloadStep`/`finalizeVideoRenderStep` in `lib/jobs/workflow.ts`, plus `scripts/resume-job.ts` | Single step primitives composed by phase runners; `resume-job.ts` delegates to `runImagePhase`/`runVideoPhase` | Done (Batch 6) |
| DUP-13 | API R2-or-local media response + Range streaming | 5 routes under `app/api/jobs/[id]/` (`assets`, `clips`, `download`, `frames`, `sources`) | `lib/http/mediaResponse.ts` | Done (Batch 7) |
| DUP-14 | Before/After image slider | Inline `BeforeAfterSlider` in `JobClient.tsx` vs `GallerySlider.tsx` | `app/components/BeforeAfterSlider.tsx` | Done (Batch 8) |
| DUP-15 | BrandMark SVG | Inline in `AuthShell.tsx` and `LandingPage.tsx` | `app/components/BrandMark.tsx` | Done (Batch 8) |
| DUP-16 | MouseParticles cursor effect | Orphaned `app/components/home/MouseParticles.tsx` vs inline `useEffect` in `JobClient.tsx` | `app/components/MouseParticles.tsx` used by `JobClient.tsx` | Done (Batch 8) |
| DUP-17 | Past-uploads reuse popover | Duplicated twice in `WorkspaceRail.tsx` (empty vs filled state) | Single `ReuseAssetsPopover` component in `WorkspaceRail.tsx` | Done (Batch 8) |
| DUP-18 | Dead components & CSS | `UploadCard.tsx`, `ControlRow.tsx`, `GallerySlider.tsx`, `STYLE_OPTIONS`, `photoCountLabel`, ~2,642 lines of dead rules in `app/styles.css` | Deleted dead components, dead exports, and AST-verified dead CSS sections | Done (Batch 8) |
| DUP-19 | Frame regeneration failure mutation | 3 duplicated `mutateJob` blocks in `workflow.ts`, `inngest/functions.ts`, `regenerate/route.ts` | Canonical `failJobStep()` in `lib/jobs/store.ts` | Done (Batch 11) |
| DUP-20 | Same-origin Bearer header scoping | `getNovartDownloadHeaders` in `novartVideo.ts` vs unscoped header leak in `nanoBanana.ts` | `sameOriginBearerHeaders()` in `lib/http/fetchWithRetry.ts` | Done (Batch 10) |
| DUP-21 | Inline `error instanceof Error` extraction & FFmpeg encoding flags | 16+ inline catch expressions across API routes/hooks/lib; duplicate audio/no-audio FFmpeg args | `formatErrorMessage()` in `lib/observability/errors.ts`; `sharedEncodeArgs` in `lib/video/ffmpeg.ts` | Done (Batch 11) |

---

## 2. Optimization Task Pool

| Batch | Task | Priority | Complexity | Status |
|---|---|---|---|---|
| 0 | Governance baseline docs (`OVERVIEW.md`, `BACKLOG.md`, `ADR.md`, `PROGRESS.md`) + `npm run typecheck` script | P0 | Low | Done (`cd8f60d`) |
| 1 | Break all 9 circular dependencies (`lib/jobs/types.ts` pure leaf) + canonical Job DTOs & presenters | P0 | Medium | Done (`eb5ec45`) |
| 2 | Centralize runtime env config (`lib/config/env.ts`), media/MIME SSOT (`lib/media/mime.ts`), LLM config split (`lib/providers/llmConfig.ts`), `lib/async/concurrency.ts`, `lib/observability/errors.ts` | P0 | Medium | Done (`161e59c`) |
| 3 | Auth security hardening (`sanitizeNextPath` open-redirect fix, `JobPage` 401 redirect, Edge `cookies.ts` SSOT, `fetchWithRetry` for Resend) | P0 | Low | Done (`7562832`) |
| 4 | Job store domain/repository separation (`store.ts` vs `store.d1.ts`/`store.local.ts`) + D1/Drizzle deduplication | P0 | High | Done (`b528878`) |
| 5 | Video provider unification (`videoCommon.ts`, single `pollAsyncVideoTask`, single `downloadRemoteVideo`, shared types & JSON-path helpers) | P0 | High | Done (`ec25407`) |
| 6 | Workflow deduplication (`lib/jobs/workflow.ts` single step composition, fix prompt-failure step bug, delete dead `runWorkflow`, modernize `scripts/resume-job.ts`) | P0 | High | Done (`8d4cfa9`) |
| 7 | API media response consolidation (`lib/http/mediaResponse.ts` with ENOENT 404 + validated Range), unified upload validation, `@/` import normalization | P1 | Medium | Done (`39f550d`) |
| 8 | UI consolidation (`BeforeAfterSlider`, `BrandMark`, `MouseParticles`, `ReuseAssetsPopover`), ObjectURL/timer leak fixes, delete dead components & AST-verified dead CSS in `app/styles.css` | P1 | High | Done (`1df53a9`) |
| 9 | Repo hygiene (`supabase/`, tracked `.DS_Store`/`work/`/`test-output.mp4`/`tsconfig.tsbuildinfo`, `README.md`), AST architecture guardrail (`scripts/check-architecture.ts` + `test/architecture.test.ts`), `npm run verify` | P0 | Medium | Done (`c0e9d8e`) |
| 10 | Round-2 Security & Adversarial Review Fixes: atomic `insertJob` + `JobAlreadyExistsError` (prevents duplicate `jobId` IDOR/R2 deletion), local/D1 `jobId` traversal guards, `extensionForImage` allowlist, `sameOriginBearerHeaders`, dot-segment open-redirect fix, stale-cookie middleware bounce fix, `.gallery-ba-slider` CSS nesting fix | P0 | High | Done (`a48883c`) |
| 11 | Round-2 Pipeline, Streaming & Client Reliability: `failJobStep`, Inngest judge batching & video timeout failure marking, `pollAsyncVideoTask` fail-fast fix, `Readable.toWeb` streaming + R2 redirect `Cache-Control` + `parseIndexParam`, `formatErrorMessage` semantics & adoption, client state/listener fixes (`JobClient`, `useUploadJob`, `WorkspaceRail`, `AuthenticatedHome`, `BeforeAfterSlider`, `LibraryClient`), temp-dir test isolation | P1 | High | Done (`e53c028`) |
| 12 | Strengthened 11-rule transitive AST architecture enforcer (`client-bundle-safety`, transitive `edge-runtime-safety`, `store-boundary`, non-test `no-orphan-modules`, AST env/helper checks) + positive detection tests + final docs sync & build verification | P0 | Medium | Done |

---

## 3. Pending Confirmation (Requires Product / Human Decision)

These items are intentionally NOT changed autonomously because they involve brand/product decisions, visual redesigns, or deleting potentially valuable user reference artifacts:

1. **Brand Color Palette Alignment (`DESIGN.md` vs `:root` in `app/styles.css`)**:
   - Already noted in `docs/STYLING.md`. Live `:root` uses teal (`--accent: #1c806e`), whereas `DESIGN.md` defines the ElevenLabs monochrome ink palette (`#292524` / `#0c0a09`). Requires human decision: update `DESIGN.md` to match live teal brand, or re-skin the app to `DESIGN.md`.
2. **Forgot-Password & Reset-Password Visual Alignment**:
   - `app/login/page.tsx` and `app/signup/page.tsx` use the redesigned split `AuthShell` (`AuthShell.module.css`), while `app/forgot-password/page.tsx` and `app/reset-password/page.tsx` still reference legacy `.auth-page` / `.auth-card` / `.auth-form` classes (whose CSS rules were already removed in an earlier migration, leaving those two pages mostly unstyled). Migrating them to `AuthShell` changes visible UI layout and requires product confirmation.
3. **Root Sample Media & Legacy `public/` Media Files**:
   - Large binary/data files tracked at repo root with zero code references: `0_Cosmic_Doorway_3840x2160.mp4` (31 MB), `0_Smoke_Reflection_3840x2160.mp4` (16 MB), `kling_20260418_作品_16_9_cinem_2516_0.mp4` (14 MB), and `pg_listings.json` (60 KB).
   - Unreferenced legacy media in `public/` (~23.3 MB total): `public/auth-bg.mp4`, `public/auth-app-bg.jpg`, `public/hero-bg.jpg`, `public/auth-hero.jpg`.
   - Left untouched until user confirms whether they can be deleted or moved out of Git.
4. **Local-Offline Mode Policy (`POST /api/jobs` Cloud Guard & Local Auth Bypass)**:
   - `app/api/jobs/route.ts` currently returns `500` when `!isCloudMode()`, even though `lib/jobs/store.local.ts` and `lib/auth/server.ts` (`node:sqlite`) support full local offline dev. Conversely, `lib/jobs/ownership.ts` bypasses authentication when `!isD1Configured()`. Confirm intended local-dev vs production fail-closed policy before altering `POST /api/jobs` or `ownership.ts`.
5. **Historical Deployment & Design Docs**:
   - `docs/supabase-vercel-deployment-guide.md`, `docs/UIUX-higgsfield-proposal.md`, and `docs/superpowers/plans/2026-04-16-nano-banana-kling-automator.md` are historical planning/reference documents. Left intact unless user asks to archive/delete them.
6. **Hardcoded Preview/Production Origin Lists**:
   - `DEFAULT_TRUSTED_ORIGINS` in `lib/auth/server.ts` and `cloudflare/r2-cors.json` share the same 3 Vercel domain strings. Moving entirely to env-only `BETTER_AUTH_TRUSTED_ORIGINS` could break existing Vercel deployments if the env var is not yet configured in Vercel project settings; kept as defaults with env extension until deployment config is confirmed.
7. **Remaining Global CSS Migration (`app/styles.css` → `*.module.css`)**:
   - After pruning provably dead CSS (~2,644 lines), the remaining live rules in `app/styles.css` cover `JobClient`/`JobLoading`, `Navbar`, `LibraryClient`, `BeforeAfterSlider`, `Lightbox`, and `forgot/reset-password`. Full migration of those live feature styles into CSS Modules is safe to do incrementally per `docs/STYLING.md` when touching each feature, without risking unintended CSS cascade/visual regressions.
