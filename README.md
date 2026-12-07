# Recruiter Assistant — Observability-Driven RAG Portfolio

An interactive portfolio chatbot that answers recruiter questions about Junhu Woo's engineering background using a production-grade Retrieval-Augmented Generation (RAG) pipeline on AWS.

Live: [junhuwoo.dev](https://junhuwoo.dev) · Stack: Next.js · AWS Lambda · API Gateway · S3 · Amazon Bedrock

---

## Architecture

```
Browser
  │
  ▼
Next.js (Vercel)          ← Server-side API proxy (keys never in browser bundle)
  │
  │  X-Api-Key (HMAC constant-time verified)
  ▼
API Gateway (prod stage)
  │
  ├─── POST /api/chat ──────► ChatFunction (Lambda)
  │                               │
  │                               ├─ Load numpy .npz index from S3 (ETag-cached in /tmp)
  │                               ├─ Embed query → Bedrock Titan Embed v2
  │                               ├─ Cosine similarity top-k retrieval
  │                               └─ Claude 3.5 Haiku generation with retrieved context
  │
  └─── GET  /api/metrics ───► MetricsFunction (Lambda)
                                  └─ CloudWatch: P50 / P99 latency + invocation count
```

### Ingestion pipeline (offline)

```
data/resume.md  ──┐
data/arkibuna.md──┤── scripts/ingest.py ──► Titan Embed ──► index.npz ──► S3
data/aws_cse_intern.md ──┘
```

Chunks are split by document section (H2/H3 headings → paragraph fallback), embedded with `amazon.titan-embed-text-v2:0`, and serialised as a numpy `.npz` archive. The Lambda downloads the archive on cold start and caches it in `/tmp` using S3 ETag comparison to avoid redundant fetches on warm containers.

---

## Engineering Decisions

### Security

**Timing-attack-safe authentication** — API key comparison uses `hmac.compare_digest()` instead of `==` so the response time does not leak information about key prefix matches:

```python
# backend/shared/auth.py
return bool(_API_KEY) and hmac.compare_digest(key, _API_KEY)
```

**Server-side proxy** — `API_URL` and `API_SECRET` are set as server-only environment variables in Vercel. The Next.js route handlers (`/app/api/chat/route.ts`, `/app/api/metrics/route.ts`) proxy requests so credentials are never embedded in the browser bundle.

**CORS origin allowlist** — Lambda enforces an exact-match allowlist for `Access-Control-Allow-Origin` rather than reflecting the incoming `Origin` header. Wildcard patterns (`*.vercel.app`) are used only in development; production locks to the canonical domain.

### Observability

The `/api/metrics` endpoint queries CloudWatch `AWS/Lambda` metrics via `get_metric_statistics` and returns structured P50/P99 latency and 24-hour invocation counts. This makes operational health visible directly in the portfolio UI without requiring access to the AWS console.

### Cold-start optimisation

The vector index is downloaded from S3 once per Lambda container lifetime and re-validated on each invocation via a lightweight `head_object` ETag check. A full re-download is only triggered when the ETag changes (i.e., after re-ingest), keeping warm-path overhead to a single S3 API call (~2 ms).

### Infrastructure split

Stateful resources (S3 bucket, IAM execution role) are managed by **Terraform** with remote state in S3, so they survive Lambda redeployments. The compute layer (Lambda, API Gateway) is managed by **AWS SAM** to enable rapid iteration without touching the Terraform state.

---

## Testing

```
backend/tests/
├── test_ingest.py          # 14 tests: chunking, embed retry, idempotency
├── test_chat_handler.py    # handler request/response contracts
└── test_metrics_handler.py # metrics aggregation logic
```

```bash
cd backend
py -m pytest tests/ -v
```

Key test categories:
- **Chunking correctness** — tiny paragraphs merge, large paragraphs split at sentence boundaries, section headings map to correct metadata categories
- **Embed retry logic** — `ThrottlingException` and `ServiceUnavailableException` trigger exponential backoff; non-retryable errors exit immediately; `max_retries` exhaustion raises `SystemExit`
- **Ingest idempotency** — running the ingest script twice on the same input produces identical chunk arrays

---

## Project Structure

```
recruiter-assistant/
├── frontend/               # Next.js 16 App Router (TypeScript + Tailwind)
│   └── src/
│       ├── app/
│       │   ├── page.tsx        # Main portfolio page
│       │   └── api/            # Server-side Lambda proxy routes
│       └── components/         # ChatPane, MetricsPanel, CaseStudyPanel, IaCPanel
├── backend/
│   ├── template.yaml           # AWS SAM template
│   ├── functions/
│   │   ├── chat/handler.py     # RAG chat endpoint
│   │   └── metrics/handler.py  # CloudWatch metrics endpoint
│   ├── shared/                 # Auth, CORS, error helpers (bundled into each function)
│   └── tests/
├── infra/                  # Terraform — S3 bucket + IAM roles
├── scripts/
│   ├── ingest.py           # Chunking + Titan embedding + S3 upload
│   └── eval_rag.py         # End-to-end RAG quality evaluation
└── DEPLOY.md               # Step-by-step deployment guide
```

---

## Local Development

### Prerequisites

- Python 3.12+
- Node.js 20+
- AWS CLI configured (`aws sts get-caller-identity`)
- AWS SAM CLI

### Frontend

```bash
cd frontend
npm install
# Create frontend/.env.local:
#   API_URL=https://<your-api-gateway>.execute-api.us-east-1.amazonaws.com/prod
#   API_SECRET=<your-api-key>
npm run dev
```

### Backend (unit tests only, no AWS required)

```bash
pip install boto3 numpy pytest
py -m pytest backend/tests/ -v
```

### Full deployment

See [DEPLOY.md](./DEPLOY.md) for the end-to-end Terraform + SAM + Vercel deployment guide.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16 (App Router), TypeScript, Tailwind CSS |
| Hosting | Vercel |
| API | AWS API Gateway (REST, prod stage) |
| Compute | AWS Lambda (Python 3.12, 512 MB) |
| Embeddings | Amazon Bedrock — Titan Embed Text v2 (1024-dim) |
| Generation | Amazon Bedrock — Claude 3.5 Haiku |
| Vector index | numpy `.npz` with cosine similarity (in-memory on Lambda) |
| Object storage | Amazon S3 |
| IaC | Terraform 1.5+ (stateful infra) + AWS SAM (compute) |

---

## System Architecture

- **Next.js Frontend**: React-based user interface providing chat panes, case study panels, metric dashboards, and IaC inspection tools.
- **Amazon Bedrock RAG Pipeline**: Retrieval-Augmented Generation pipeline leveraging AWS Bedrock foundation models for context-aware chat responses and document processing.
- **S3 Vector Store**: Amazon S3 backend utilized for storing document embeddings and source data supporting the retrieval pipeline.
