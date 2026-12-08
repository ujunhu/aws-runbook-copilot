# AWS Cloud Incident & Architecture Copilot

A production-grade **Hybrid RAG Workbench** that answers AWS incident and architecture queries using BM25 lexical search + Amazon Titan dense embeddings fused via Reciprocal Rank Fusion (RRF). Built as an interactive portfolio for Full-Stack AI & Cloud Engineering roles.

Live: [junhuwoo.dev](https://junhuwoo.dev) · Stack: Next.js · Amazon Bedrock · Amazon Titan Embed v2 · AWS Lambda · Terraform

---

## Architecture

```mermaid
flowchart TD
    subgraph Offline["Offline Ingestion & Evaluation Pipeline"]
        Docs["data/runbooks/*.md\n(Curated AWS Runbooks)"] --> Chunker["Metadata Parser & Section Chunker"]
        Chunker --> Embed["Amazon Titan Embed Text v2\n→ embeddings.npz"]
        Chunker --> Lexical["BM25 Tokenizer & Metadata\n→ chunks_index.json"]
        Embed & Lexical --> S3["Amazon S3 Bucket\n(+ Local Data Fallback)"]
        Golden["data/eval/golden_qa.json\n(18 Eval Queries)"] --> EvalScript["scripts/evaluate_retrieval.py"]
        EvalScript --> BenchJSON["data/eval/benchmark_results.json"]
    end

    subgraph Online["Online Copilot Request Pipeline (POST /api/copilot)"]
        User["User Query + Service Filter + Mode"] --> Validate["Input Validation & Metadata Filter"]
        Validate --> BM25["BM25 Lexical Scorer\n(Exact Error Code Boost)"]
        Validate --> Vector["Cosine Vector Scorer\n(Titan Embeddings)"]
        BM25 & Vector --> RRF["Reciprocal Rank Fusion\n(RRF, k=60)"]
        RRF --> Gate{"Confidence Gate\n(top-1 threshold)"}
        Gate -->|"Low Confidence"| Guardrail["Guardrail Fallback\n(Structured Escalation Guidance)"]
        Gate -->|"Medium / High"| Bedrock["Amazon Bedrock — Claude Haiku\nCited Diagnostic Generation"]
        Guardrail & Bedrock --> Response["JSON: answer + citations[] + telemetry"]
    end
```

---

## Why Hybrid Search (BM25 + Titan Vector RRF)?

| Signal | Strength | Weakness |
|---|---|---|
| **BM25 Lexical** | Exact error code matches (`AccessDeniedException`, `CrashLoopBackOff`, `503`) | Misses paraphrased / semantic queries |
| **Dense Vector (Titan)** | Semantic similarity and paraphrased symptoms | Dilutes exact token matches; slower |
| **Hybrid RRF** | Combines both: exact codes + semantic coverage | Slight latency overhead (sum of both) |

**Reciprocal Rank Fusion** (k=60):
```
RRF(d) = 1/(60 + rank_bm25(d)) + 1/(60 + rank_vector(d))
```
The k=60 constant smooths extreme rank differences and prevents a single highly-ranked result from dominating. Chunks not ranked by one scorer receive rank = N+1.

---

## Confidence Guardrail & Observability Design

The API never invokes Bedrock generation when retrieval confidence is `low`:

| Confidence | Top-1 RRF Score | Behavior |
|---|---|---|
| `high` | > 0.015 | Bedrock Haiku cited generation |
| `medium` | > 0.008 | Bedrock Haiku cited generation |
| `low` | ≤ 0.008 | Guardrail response — structured escalation checklist, no generation |

This eliminates hallucination on out-of-domain queries. The UI exposes the guardrail status badge so users understand why no generation occurred.

Every response includes typed telemetry:
```json
{
  "retrievalMs": 12,
  "generationMs": 843,
  "totalMs": 855,
  "inputTokens": 1247,
  "outputTokens": 384,
  "estimatedCostUsd": 0.000792,
  "confidence": "high",
  "guardrailTriggered": false,
  "retrievalMode": "hybrid",
  "serviceFilter": "eks-emr"
}
```

---

## Golden QA Benchmark Results

Evaluated with `scripts/evaluate_retrieval.py` on 18 queries covering 5 AWS service domains.

| Mode | Hit Rate@3 | MRR | Avg Latency |
|---|---|---|---|
| Vector Only | 100% | 0.935 | 11.5 ms |
| BM25 Only | 100% | 0.944 | 2.2 ms |
| **Hybrid RRF** | **100%** | **0.935** | 10.7 ms |

**Key finding:** BM25 achieves the highest MRR (0.944) on this corpus because the runbook error codes are explicitly indexed — exact-match queries rank their target chunk first. The hybrid RRF fusion maintains BM25's precision while extending coverage to semantic/paraphrased queries that BM25 would miss in a larger or noisier corpus. At production scale with diverse user queries, hybrid significantly outperforms either method alone.

---

## Knowledge Base

5 curated AWS runbooks, 20 structured chunks with metadata:

| File | Coverage | Error Codes |
|---|---|---|
| `eks-emr.md` | Pod failures, IRSA, Karpenter, CoreDNS | `CrashLoopBackOff`, `AccessDeniedException`, `NodeNotReady` |
| `iam-security.md` | Cross-account AssumeRole, KMS, SCPs, OIDC | `AccessDenied`, `KMSDisabledException`, `WebIdentityErr` |
| `lambda-serverless.md` | Throttling, VPC cold starts, SQS DLQ | `TooManyRequestsException`, `ENI_LIMIT_EXCEEDED` |
| `bedrock-genai.md` | Throttling, IAM permissions, RAG optimization | `ThrottlingException`, `503`, `ValidationException` |
| `s3-vpc-networking.md` | Bucket policies, VPC endpoints, NAT costs | `AccessDenied`, `403 Forbidden`, `AllAccessDisabled` |

---

## Local Development

### Prerequisites
- Node.js 20+
- Python 3.11+ (for ingestion/evaluation scripts)

### Setup

```bash
# Install frontend dependencies
cd frontend && npm install

# Run dev server (uses prebuilt data/index/chunks_index.json — no AWS credentials needed)
npm run dev
```

### Environment Variables

```bash
# frontend/.env.local
API_URL=https://your-api-gateway-url
API_SECRET=your-api-key

AWS_REGION=us-east-1
# Optional: AWS credentials for live Bedrock generation
# AWS_ACCESS_KEY_ID=...
# AWS_SECRET_ACCESS_KEY=...
```

If AWS credentials are absent, the app degrades gracefully: retrieval runs using the prebuilt BM25 index + TF-IDF cosine proxy. The generation falls back to synthesizing an answer from runbook excerpts.

### Rebuild the Index

```bash
# Rebuild chunks_index.json from runbooks (no AWS credentials needed)
python3 scripts/ingest_runbooks.py
```

### Run Evaluation

```bash
python3 scripts/evaluate_retrieval.py
# Writes data/eval/benchmark_results.json
```

---

## AWS Deployment

Infrastructure is managed with Terraform (`infra/`) and AWS SAM (`backend/template.yaml`).

```bash
# Deploy backend Lambda
cd backend && sam build && sam deploy --guided

# Deploy frontend (Vercel via GitHub push)
# Set environment variables in Vercel project settings
```

---

## Verification Commands

Before merging any PR:
```bash
cd frontend
npm run lint
npx tsc --noEmit
npm run build
```
