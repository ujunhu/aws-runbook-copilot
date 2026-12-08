# Agent Execution Guidelines (ujunhu-portfolio)

## Tech Stack
- **Frontend:** Next.js 16 (App Router), TypeScript (strict), Tailwind CSS v4 — all in `frontend/`
- **AI / RAG:** Amazon Bedrock (Claude Haiku 4.5), Amazon Titan Embed Text v2, Hybrid BM25 + Vector RRF retriever
- **Storage:** Amazon S3 for `.npz` embeddings; prebuilt `data/index/chunks_index.json` for local/CI fallback
- **Infrastructure:** Vercel (frontend), Terraform (`infra/`), AWS SAM (`backend/`)

## Directory Conventions
```
frontend/           # Next.js App Router project (run all npm commands from here)
  src/app/          # Pages and API routes
  src/components/   # React components
  src/lib/
    runbooks/       # schema.ts (types) + parser.ts (markdown parser)
    rag/            # bm25.ts, hybrid-retriever.ts
    types/          # copilot.ts (CopilotResponse, CitationItem, etc.)
data/
  runbooks/         # 5 curated AWS runbook .md files (committed)
  index/            # chunks_index.json — prebuilt BM25 index (committed)
  eval/             # golden_qa.json, benchmark_results.json (committed)
scripts/
  ingest.py         # Original resume/doc ingestion
  evaluate_retrieval.py  # Runs 18-query golden QA eval, writes benchmark_results.json
backend/            # AWS SAM Lambda functions
infra/              # Terraform IaC
```

## Environment Variables
```bash
# frontend/.env.local
API_URL=https://your-api-gateway-url   # Legacy backend Lambda proxy
API_SECRET=your-api-key                 # Legacy HMAC key
AWS_REGION=us-east-1                    # Bedrock region
# AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (optional — app works without them)
```

## Local Dev Fallback Behavior
When AWS credentials are absent (local dev, CI, preview builds):
- `hybrid-retriever.ts` loads `data/index/chunks_index.json` and computes BM25 + TF-IDF cosine proxy scores — **no AWS calls**
- `/api/copilot` catches Bedrock errors and falls back to a synthesized answer from retrieved chunk excerpts
- The app does **not** crash or return 500 — it degrades gracefully

## Required Verification Commands
Run from `frontend/` before finishing any task. All must pass with **zero errors**:
```bash
npm run lint
npx tsc --noEmit
npm run build
```

## Strict Guardrails
- **Never** commit `.env`, `.env.local`, API keys, AWS credentials, `SPEC.md`, or `FEEDBACK.md`
- **Never** commit `data/*.md` (resume files are private) — only `data/runbooks/`, `data/index/`, `data/eval/`
- **Never** rename existing environment variables or alter Terraform state/backend configs without explicit instruction
- **Never** run `git push`, `gh pr create`, or destructive git commands (`reset --hard`, `push --force`)
- **No `any` types** in new TypeScript modules — use explicit types or generics
- **Keep `/api/chat`** backwards-compatible with the existing Lambda backend proxy

## Key API Contracts
- `POST /api/copilot` — See `src/lib/types/copilot.ts` for `CopilotRequest` / `CopilotResponse`
- `GET /api/benchmarks` — Returns `data/eval/benchmark_results.json`
- `POST /api/chat` — Legacy proxy to Lambda backend (preserve contract)
- `GET /api/metrics` — Legacy CloudWatch metrics proxy
