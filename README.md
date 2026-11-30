# Photo to Video — AI Interior Video Studio

Automated AI interior restyling and real-estate listing video generator built with Next.js 15 App Router, React 19, Cloudflare D1 + Drizzle ORM, Cloudflare R2, Better Auth, Inngest, and FFmpeg.

## How the Pipeline Works

1. **Upload 1–6 room photos** directly to Cloudflare R2 via presigned PUT URLs (with local filesystem fallback in offline dev), selecting an interior style, aspect ratio, resolution, and optional per-photo notes.
2. **Phase 1 — Restyled Frames & Consistency Judge**: A vision LLM (`LLM_*`) writes a structure-locked prompt per photo, the image provider (`IMAGE_*`, default Novart `nova-image-2`) renders the restyled frame, the job enters `awaiting_review`, and a best-effort structural-consistency judge (`JUDGE_*` / `LLM_*`) scores architectural fidelity.
3. **Human Review (`/jobs/[id]`)**: Compare Before/After sliders, inspect judge findings, regenerate individual frames with appended instructions, and approve to begin video generation.
4. **Phase 2 — Video Clips & Final Timeline**: Generate transition clips via Novart Studio (`nova-video-k-3`), Kling `image2video`, or Kling `skill`, then normalize and concatenate multi-clip sequences into a final MP4 with FFmpeg.

When cloud/API credentials are omitted outside production, the app automatically falls back to local `.data/` storage (`node:sqlite` + JSON) and preview placeholders so the full UI and job lifecycle can be exercised locally.

## Environment Configuration

Copy `.env.example` to `.env.local` and fill in the services you need:

- **Cloudflare D1**: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_API_TOKEN`
- **Cloudflare R2**: `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` (optional `R2_ENDPOINT`)
- **Better Auth**: `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (optional `BETTER_AUTH_TRUSTED_ORIGINS`, `RESEND_API_KEY`, `EMAIL_FROM`)
- **Inngest Durable Queue**: `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` (or `INNGEST_DEV=1` locally; falls back to Next.js `after()` when unset)
- **Vision Prompt & Judge LLM**: `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` (optional `JUDGE_MODEL`, `JUDGE_LLM_BASE_URL`, `JUDGE_LLM_API_KEY`, `JUDGE_THRESHOLD`)
- **Image Generation**: `IMAGE_BASE_URL`, `IMAGE_API_KEY`, `IMAGE_MODEL`, `IMAGE_API_FORMAT` (`openai-images` or `gemini-native`)
- **Video Generation**: `KLING_PROVIDER` (`novart`, `image2video`, or `skill`), `KLING_API_BASE_URL`, `KLING_API_KEY` (or `KLING_ACCESS_KEY` + `KLING_SECRET_KEY` for official Kling JWT), `KLING_MODEL`, `KLING_DURATION_SECONDS`, `KLING_RESOLUTION`, `KLING_SOUND`

See [.env.example](.env.example) for the full list of optional concurrency, polling, and Kling Skill template variables.

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### Helpful Scripts

- `npm run verify`: run TypeScript typecheck, CSS Module token lint, AST architecture guardrails, and the full test suite.
- `npm run build`: verify the production Next.js build.
- `npm run db:generate` / `npm run db:migrate` / `npm run db:studio`: Drizzle Kit commands for Cloudflare D1 (`lib/db/schema.ts`).
- `npm run inngest:dev`: run the local Inngest dev server against `http://localhost:3000/api/inngest`.
- `npm run kling:jwt`: generate and inspect an official Kling AK/SK JWT bearer token from `.env.local`.
- `npm run judge:gallery`: evaluate `judgeFrame()` across the gallery before/after control pairs.

## Architecture Documentation

See [docs/architecture/OVERVIEW.md](docs/architecture/OVERVIEW.md), [docs/architecture/ADR.md](docs/architecture/ADR.md), and [docs/STYLING.md](docs/STYLING.md) for module boundaries, state ownership, styling rules, and architecture decisions enforced automatically by `npm run check:arch`.
