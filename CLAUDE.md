# Agent Execution Guidelines (aws-runbook-copilot)

## Tech Stack
- **Frontend:** Next.js 16 (App Router), TypeScript (strict), Tailwind CSS v4 — all in `frontend/`
- **AI / RAG:** Amazon Bedrock (Claude Haiku 4.5 via Cross-Region Inference Profile `us.anthropic.claude-haiku-4-5-20251001-v1:0`), Amazon Titan Embed Text v2, Hybrid BM25 + Vector RRF retriever
- **Storage:** Amazon S3 for `.npz` embeddings; prebuilt `data/index/chunks_index.json` for local/CI fallback
- **Infrastructure:** Vercel (frontend + `/api/copilot` on the Node runtime calling Bedrock directly); `infra/` (Terraform) and `backend/` (AWS SAM) hold a pre-existing Lambda stack that is no longer wired into the frontend — kept intact so its remote state and deployed resources are preserved

## Directory Conventions
```
frontend/           # Next.js App Router project (run all npm commands from here)
  src/app/          # Pages and API routes
  src/components/   # React components (CopilotPane, TelemetryInspector, EngineerHeader)
  src/lib/
    runbooks/       # schema.ts (types) + parser.ts (markdown parser)
    rag/            # bm25.ts, hybrid-retriever.ts
    types/          # copilot.ts (CopilotResponse, CitationItem, etc.)
data/
  runbooks/         # 5 curated AWS runbook .md files (committed) — 21 chunks total
  index/            # chunks_index.json — prebuilt BM25 index (committed)
  eval/             # golden_qa.json (18 queries), benchmark_results.json (committed)
scripts/
  build_runbook_index.py # Rebuilds data/index/chunks_index.json from data/runbooks/*.md
  evaluate_retrieval.py  # Runs 18-query golden QA eval, writes benchmark_results.json
backend/            # Legacy AWS SAM Lambda stack — no longer wired to the frontend; kept so deployed resources stay reachable
infra/              # Legacy Terraform IaC — do not rename resources (state would drift)
```

## Environment Variables
```bash
# frontend/.env.local
AWS_REGION=us-east-1                    # Bedrock region
AWS_ACCESS_KEY_ID=<optional>            # Optional — omitting triggers local TF-IDF fallback
AWS_SECRET_ACCESS_KEY=<optional>        # Optional — omitting triggers local TF-IDF fallback
BEDROCK_MODEL_ID=us.anthropic.claude-haiku-4-5-20251001-v1:0  # Cross-Region Inference Profile — bare foundation-model ID will 400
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
- **Never** commit `.env`, `.env.local`, API keys, or AWS credentials
- **Never** rename resources in `infra/` or `backend/` — the stack is deployed and state would drift
- **Never** run `git push`, `gh pr create`, or destructive git commands (`reset --hard`, `push --force`)
- **No `any` types** in new TypeScript modules — use explicit types or generics

## Key API Contracts
- `POST /api/copilot` — See `src/lib/types/copilot.ts` for `CopilotRequest` / `CopilotResponse`
- `GET /api/benchmarks` — Returns `data/eval/benchmark_results.json`
