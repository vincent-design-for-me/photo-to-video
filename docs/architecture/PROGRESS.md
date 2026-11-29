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
- **Status**: Done
- **Changes**:
  - Turned `lib/jobs/types.ts` into a 0-import pure leaf owning `WorkflowConfig`, `FrameJudgement`, `JobPatch`, `ClaimExecutionOptions`, `ClaimResult`, `PublicVideoJob`, `JobDetailPayload`, `toPublicJob`, `toJobDetailPayload`.
  - Eliminated all **9 circular dependencies** across `lib/jobs/` and `lib/db/`.
  - Removed duplicated `sanitizeJob` in API routes & `JobPage`, and duplicated job DTO types in `JobClient.tsx` and `workspace/types.ts`.
  - Exported `MAX_JOB_IMAGES = 6` in `lib/jobs/config.ts`.
- **Verification**: `npm run typecheck`, `npm test` (55/55), AST cycle check = **0 cycles**.
