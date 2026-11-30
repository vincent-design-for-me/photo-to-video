# Photo-to-Video Architecture Map & Governance Baseline

> Created: 2026-11-29 | Worktree branch: `refactor/architecture-governance` | Base commit: `ef8adbf`

## 1. Product Reality & Business Constraints

Photo-to-Video is an AI interior restyling and real-estate listing video generator built on Next.js 15 App Router + React 19 + TypeScript:

1. **Public Surface**: Static marketing landing page (`/` when signed out), static GPT-Image2 Prompt Library (`/library`), and auth routes (`/login`, `/signup`, `/forgot-password`, `/reset-password`, plus legacy compatibility routes `/auth/*` and `/history` redirect).
2. **Authenticated Workspace**: Server-branched `/` renders a split-screen workspace (`WorkspaceRail` + `WorkspaceCanvas`) where users upload 1–6 interior room photos (direct-to-R2 presigned PUTs with multipart fallback), select one of 8 interior styles, aspect ratio (`16:9`, `1:1`, `3:4`), resolution (`720p`, `1080p`, `4k`), and optional per-photo instructions.
3. **Two-Phase Async Pipeline**:
   - **Phase 1 (Image Generation & Consistency Judging)**: For each photo, generate an interior-redesign prompt via vision LLM (`LLM_*`), generate the restyled frame (`IMAGE_*` via `openai-images` / `gemini-native` / `@google/genai`), upload to R2 (or local FS), transition job to `awaiting_review`, then best-effort score structural consistency (`judgeFrame`).
   - **Human-in-the-Loop Review (`/jobs/[id]`)**: User compares before/after sliders, inspects judge findings, optionally regenerates individual frames with appended instructions, and approves to start Phase 2.
   - **Phase 2 (Video Generation & FFmpeg Render)**: Generate transition clips from `(source, frame)` via `novart` (`nova-video-k-3`), `image2video` (Kling official), or `skill` (Kling Skill API), concatenate multiple clips with FFmpeg into `final.mp4`, and transition job to `complete`.
4. **Deployment & Runtime Constraints**:
   - **Vercel (`sin1`)**: Serverless functions with 300s maxDuration, 4.5 MB request body limit (hence direct R2 uploads), and static public routes (root `app/layout.tsx` must stay free of request-time headers/cookies).
   - **Cloudflare D1 + Drizzle ORM**: HTTP REST client (`D1HttpDatabase`) powering Better Auth + `jobs` table with optimistic CAS on `updated_at`.
   - **Cloudflare R2**: S3-compatible object storage accessed via AWS SDK presigned URLs.
   - **Inngest**: Durable async queue (`job/images.requested`, `job/video.requested`, `job/frame.regenerate.requested`, concurrency capped at Free-plan limit 5) with automatic fallback to Next.js `after()` when unconfigured.
   - **Offline Local Dev/Test Fallback**: Local `.data/jobs/<id>/job.json` + `.data/auth.sqlite` (`node:sqlite`) + preview clip/frame fallbacks outside production.

---

## 2. Target Architecture Map (Layered Dependency Direction)

```
app/ (Next.js App Router: RSC Pages, Layouts, Client Components, API Routes)
  ├── app/components/         Pure reusable UI primitives (Icon, BrandMark, BeforeAfterSlider, MouseParticles, Navbar)
  ├── app/components/home/    Home workspace & landing page feature modules
  ├── app/components/auth/    Auth layout shell
  ├── app/(app)/              Authenticated RSC group (AppLayout -> Navbar(initialUser), HomePage, Jobs/[id])
  └── app/api/                Thin HTTP adapters (auth, ownership, validation, media streaming, dispatch)
        │
        ▼  (strictly one-way: lib/ NEVER imports app/)
lib/ (Application & Infrastructure Modules)
  ├── lib/jobs/types.ts       PURE LEAF (0 internal imports) — Job domain models, DTOs, presenter helpers
  ├── lib/config/env.ts       SSOT runtime configuration & env parsers
  ├── lib/media/mime.ts       SSOT upload limits, MIME/extension helpers
  ├── lib/async/concurrency.ts Browser-safe bounded concurrency primitive
  ├── lib/observability/      Lightweight error formatting utilities
  ├── lib/prompts/            Interior style catalog & prompt preambles
  ├── lib/http/               fetchWithRetry & HTTP media/range response helpers
  ├── lib/auth/               Better Auth server/client, Edge-safe paths/cookies/middleware, RSC cached session
  ├── lib/cloudflare/         D1 config + D1HttpDatabase REST adapter
  ├── lib/db/                 Drizzle schema & cached AppDb factory
  ├── lib/providers/          LLM/Judge config, Nano Banana image gen, Judge, unified Video providers (Novart/Kling/Skill)
  ├── lib/video/              Timeline planner & FFmpeg processor
  ├── lib/jobs/               Stale checks, R2 storage, JobRepository adapters (D1/local) + canonical store, workflow, judging, ownership
  └── lib/inngest/            Inngest client, typed events, durable functions, and dispatch facade
```

---

## 3. Baseline Dependency Graph Audit (Pre-Refactor)

### Circular Dependencies Discovered (9 cycles — ALL targeted for elimination in Batch 1)
1. `lib/jobs/workflow.ts -> store.ts -> store.local.ts -> config.ts -> workflow.ts`
2. `lib/jobs/stale.ts -> types.ts -> workflow.ts -> store.ts -> store.local.ts -> stale.ts`
3. `lib/jobs/workflow.ts -> store.ts -> store.local.ts -> store.d1.ts -> lib/db/index.ts -> lib/db/schema.ts -> workflow.ts`
4. `lib/jobs/types.ts -> workflow.ts -> store.ts -> store.local.ts -> store.d1.ts -> lib/db/index.ts -> lib/db/schema.ts -> types.ts`
5. `lib/jobs/stale.ts -> types.ts -> workflow.ts -> store.ts -> store.local.ts -> store.d1.ts -> stale.ts`
6. `lib/jobs/types.ts -> workflow.ts -> store.ts -> store.local.ts -> store.d1.ts -> types.ts`
7. `lib/jobs/types.ts -> workflow.ts -> store.ts -> store.local.ts -> types.ts`
8. `lib/jobs/types.ts -> workflow.ts -> judging.ts -> judgements.ts -> types.ts`
9. `lib/jobs/types.ts -> workflow.ts -> types.ts`

**Root cause**: `WorkflowConfig` is defined in `lib/jobs/workflow.ts` (high-level orchestrator) and imported by leaf modules (`types.ts`, `config.ts`, `db/schema.ts`), plus `store.local.ts` imports types from `store.d1.ts`.

---

## 4. State Ownership Map

| State Domain | Authoritative Owner | Storage / Transport | Consumers |
|---|---|---|---|
| User identity & sessions | `lib/auth/server.ts` (Better Auth) | Cloudflare D1 (`user`, `session`, `account`, `verification`, `rateLimit`) / `.data/auth.sqlite` + signed cookie cache (5m) | `middleware.ts` (cookie presence), `lib/auth/session.ts` (`getServerUser`, React `cache`), `authClient.useSession()` |
| Job lifecycle, steps, frames, clips, judgements, review decisions | `lib/jobs/store.ts` (canonical domain operations over `JobRepository`) | Cloudflare D1 (`jobs` table with CAS on `updated_at`) / `.data/jobs/<id>/job.json` (locked atomic rename) | `lib/jobs/workflow.ts`, `lib/jobs/judgements.ts`, `lib/inngest/functions.ts`, `app/api/jobs/**`, `app/(app)/jobs/[id]/page.tsx` |
| Binary media assets (sources, frames, clips, final MP4) | `lib/jobs/storage.ts` | Cloudflare R2 (presigned GET/PUT URLs) / local filesystem | `app/api/jobs/upload-urls`, `app/api/jobs/**`, `lib/jobs/workflow.ts` |
| Async execution orchestration | `lib/inngest/dispatch.ts` + `functions.ts` | Inngest Cloud/Dev durable steps (or Next.js `after()` fallback) | `app/api/jobs/[id]/run`, `/approve`, `/frames/[index]/regenerate` |
| Workspace upload draft (files, previews, ratio, style, resolution, notes) | `app/components/home/useUploadJob.ts` | Client React state + Object URLs | `AuthenticatedHome`, `WorkspaceRail`, `Lightbox` |
| Workspace job history list & filters | `AuthenticatedHome.tsx` (polling + optimistic insert) & `WorkspaceCanvas.tsx` (view/filter/search UI state) | `/api/jobs` polling when active jobs exist | `AuthenticatedHome`, `WorkspaceCanvas`, `WorkspaceRail` (`reusableAssets`) |
| Job detail view & review state | `app/(app)/jobs/[id]/page.tsx` (SSR seed) + `JobClient.tsx` (client polling + localRegen + selected tile + lightbox) | `/api/jobs/[id]` polling until terminal (`complete`/`failed`) | `JobClient` |
| Prompt library filters & modal | `app/library/LibraryClient.tsx` | Static JSON (`data/prompts.json`) + client React state | `LibraryPage` |

---

## 5. Technical Solutions Inventory

| Concern | Current Solution(s) | Governance Verdict |
|---|---|---|
| Framework | Next.js 15.5.15 App Router, React 19, TypeScript 5.8 (strict) | Canonical — add `npm run typecheck` |
| Auth | Better Auth 1.7 + D1 / `node:sqlite` + Edge cookie check | Canonical — unify cookie constants & harden redirect sanitizer |
| Database / ORM | Cloudflare D1 REST (`D1HttpDatabase`) + Drizzle ORM 0.45 | Canonical — deduplicate HTTP execution & `AppDb` caching; delete legacy `supabase/` |
| Object Storage | Cloudflare R2 via `@aws-sdk/client-s3` + presigner | Canonical — unify API response/streaming layer |
| Async Queue | Inngest v4 + Next.js `after()` fallback | Canonical — share single workflow step primitives |
| Image Generation | `openai-images` (Novart default), `gemini-native`, `@google/genai` | Canonical — unify config, MIME, and preview fallback |
| Video Generation | `novart` (`nova-video-k-3`), `image2video` (Kling), `skill` (Kling Skill) | Canonical — unify behind shared video provider types, single polling engine & single downloader |
| Video Composition | `ffmpeg-static` + `lib/video/ffmpeg.ts` + `lib/video/timeline.ts` | Canonical — share centralized env config |
| Styling | CSS Modules (`*.module.css` + stylelint token enforcement) + frozen global `app/styles.css` | Canonical hybrid — prune provably dead legacy rules from `app/styles.css`; keep palette decision in Pending Confirmation |
| Icons & Primitives | `@hugeicons-pro/core-stroke-rounded` via `app/components/Icon.tsx`, Radix Tabs & Popover | Canonical — unify `BrandMark`, `BeforeAfterSlider`, `MouseParticles` |
| Testing | Node native `node:test` + `tsx` (54 baseline tests) + `stylelint` | Canonical — expand unit/contract coverage + add AST architecture checks |

---

## 6. Spec & Norm Deviation Inventory (Baseline)

1. **`CLAUDE.md` vs `package.json`**: `CLAUDE.md` requires `npm run typecheck`, but `package.json` had no `typecheck` script.
2. **`README.md` vs Production Stack**: `README.md` still documents Supabase env vars and omits Cloudflare D1/R2, Better Auth, Inngest, Drizzle, and Novart Studio.
3. **Legacy `supabase/` directory**: Still committed despite complete migration to Cloudflare D1/R2 + Better Auth (`0a1c590`, `59c0a32`).
4. **Tracked junk in git**: `.DS_Store` (3 copies), `tsconfig.tsbuildinfo`, `work/concat.txt`, `work/normalized-0.mp4`, `work/normalized-1.mp4`, `test-output.mp4`.
5. **Deep relative imports**: 12 API route files import via `../../../...` instead of `@/`.
6. **Open redirect surface**: `app/auth/callback/route.ts`, `app/login/page.tsx`, and `lib/auth/paths.ts` (`//evil.com`) lack strict same-origin path sanitization.
7. **Expired-session crash on `/jobs/[id]`**: `JobPage` throws 500 on 401 instead of redirecting to `/login?next=/jobs/[id]`.
8. **Misattributed step failure**: `workflow.ts` marks `image` step `"failed"` if the `prompt` step throws.
9. **Missing ENOENT handling**: `/api/jobs/[id]/frames/[index]`, `/sources/[index]`, `/download` throw 500 instead of 404 when a local file is missing; `/clips/[index]` does not validate Range headers.
10. **Open design system divergence**: `:root` brand colors vs `DESIGN.md` (already tracked in `docs/STYLING.md` — Pending Confirmation).
