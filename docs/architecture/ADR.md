# Architecture Decision Records (ADRs)

## ADR-001: Pure Leaf Domain Models (`lib/jobs/types.ts`)
- **Context**: `WorkflowConfig` lived inside `lib/jobs/workflow.ts` (high-level orchestrator), causing 9 circular dependency loops across `types.ts`, `config.ts`, `stale.ts`, `store*.ts`, `judging.ts`, and `lib/db/schema.ts`. Meanwhile, `JobClient.tsx` and `workspace/types.ts` re-declared duplicate DTO types, and 3 places independently stripped `rootDir`.
- **Decision**: Make `lib/jobs/types.ts` a 0-import pure leaf module owning all Job domain types (`WorkflowConfig`, `FrameJudgement`, `StoredFrameJudgement`, `ReviewDecision`, `VideoJob`, `PublicVideoJob`, `JobDetailPayload`, `JobPatch`, `ClaimExecutionOptions`, `ClaimResult`) plus canonical DTO presenters (`toPublicJob`, `toJobDetailPayload`).
- **Consequences**: Eliminates all 9 circular dependencies permanently; establishes a single source of truth for job schemas across DB, server APIs, RSC pages, and client UI.

## ADR-002: Centralized Runtime Configuration & Media Primitives
- **Context**: `process.env` was read ad-hoc across 14 files with 5 duplicated `allowPreviewFallback()` implementations (one with inverted production default), 4 copies of polling env reads, and 8 copies of MIME/extension/data-URI logic. `getLLMConfig`/`getJudgeLLMConfig` lived inside `geminiCompat.ts` despite being OpenAI-compatible chat-completion configs.
- **Decision**: Centralize runtime tuning/fallback/polling/stale/threshold config in `lib/config/env.ts`, image/upload constraints & MIME helpers in `lib/media/mime.ts` (and Node file helpers in `lib/media/files.ts`), LLM/judge config in `lib/providers/llmConfig.ts`, and bounded concurrency in browser-safe `lib/async/concurrency.ts`.
- **Consequences**: Single place to audit defaults and env overrides; zero drift between client, API routes, workflow, and providers.

## ADR-003: Separation of Job Domain State Machine from Persistence Adapters
- **Context**: `lib/jobs/store.d1.ts` and `lib/jobs/store.local.ts` each implemented ~240 identical lines of business logic (`computeOutputDimensions`, `createJob`, `claimJobExecution`, `claimFrameRegeneration`, `updateJobStep`), already beginning to drift (monotonic timestamp in D1 vs wall clock in local FS).
- **Decision**: Define a narrow `JobRepository` persistence interface (`ensureJobDirs`, `getJob`, `writeJob`, `mutateJob`, `buildJobAsset`, `getJobsByUser`). Implement only persistence in `store.d1.ts` and `store.local.ts`, and host all domain construction and state-transition rules once in `lib/jobs/store.ts` via `createJobStore(repo)`.
- **Consequences**: Guarantees identical state-machine behavior across Cloudflare D1 and local dev/tests; cuts ~240 duplicated lines; makes store business logic directly testable against both adapters.

## ADR-004: Unified Video Provider Contract & Single Async Polling Engine
- **Context**: `kling.ts`, `klingSkill.ts`, and `novartVideo.ts` duplicated types, polling loops (~80 lines each), video downloads, preview placeholder creation, and nested JSON path extraction. `pollKlingTask` and `pollKlingSkillTask` also duplicated response parsing from their `*Once` functions.
- **Decision**: Extract `lib/providers/videoCommon.ts` with canonical types (`VideoClipInput`, `VideoSubmissionResult`, `VideoStatusCheck`), one `pollAsyncTask()` loop, one `downloadRemoteVideo()`, one `createFallbackPlaceholder()`, and one `findString()`/`getNested()` helper. All three providers delegate polling and downloading to `videoCommon.ts`.
- **Consequences**: One retry/timeout/error-classification implementation for all video providers; easy to add or retire providers without copy-pasting polling mechanics.

## ADR-005: Composed Single-Primitive Workflow Engine
- **Context**: `lib/jobs/workflow.ts` (779 lines) contained two parallel implementations of both image generation (`runImagePhase` vs `processSingleImageFrame`) and video generation (`runVideoPhase` vs `submitClipGenerationStep`/`finalizeClipDownloadStep`/`finalizeVideoRenderStep`), plus a third manual reimplementation in `scripts/resume-job.ts`.
- **Decision**: Make atomic step primitives (`processSingleImageFrame`, `judgeSingleImageFrame`, `submitClipGenerationStep`, `finalizeClipDownloadStep`, `finalizeVideoRenderStep`) and shared internal helpers the single canonical implementation. Compose `runImagePhase` and `runVideoPhase` directly from those primitives, delete dead `runWorkflow`, and delegate `scripts/resume-job.ts` to `runVideoPhase`.
- **Consequences**: Zero behavior divergence between Inngest durable mode, Next.js `after()` fallback mode, and CLI recovery; cuts workflow size roughly in half.

## ADR-006: Unified API Media Response & Range Streaming Helper
- **Context**: Five job asset API routes duplicated R2-redirect vs local FS read logic, lacked ENOENT-to-404 handling in 3 routes, and performed unchecked HTTP `Range` parsing in `/clips/[index]`.
- **Decision**: Encapsulate R2 signed redirect, local file serving with clean 404 on ENOENT, and validated RFC-compliant byte-range streaming (with 416 responses) in `lib/http/mediaResponse.ts`.
- **Consequences**: Consistent security, caching, error codes, and range streaming across all media endpoints.

## ADR-007: Enforceable Architecture via TypeScript AST Checks
- **Context**: Engineering norms documented only in markdown inevitably erode under rapid or parallel Agent development.
- **Decision**: Implement `scripts/check-architecture.ts` (and mirror in `test/architecture.test.ts`) using TypeScript's Compiler API to statically verify zero cycles, layer boundaries, Edge-runtime safety, `@/` import discipline, config SSOT, zero `supabase` residue, and zero orphaned modules. Wire into `npm run verify`.
- **Consequences**: Architectural invariants are mechanically enforced on every test run and CI check.
