# aws-runbook-copilot

Hybrid-RAG workbench for AWS incident triage. BM25 + Titan vector scores are fused with Reciprocal Rank Fusion, every answer is grounded in cited runbook sections, and out-of-domain queries short-circuit before Bedrock is ever called.

Live: [ujunhu-portfolio.vercel.app](https://ujunhu-portfolio.vercel.app)

<!--
Drop three captures here when ready:
1. frontend/public/screenshots/high-confidence.png — in-domain query with citations
2. frontend/public/screenshots/ood-guardrail.png   — OOD query with the guardrail panel
3. frontend/public/screenshots/telemetry.gif       — live token / cost / latency inspector
-->

## System Architecture

- **Next.js Frontend (`frontend/`)**: Web UI and API routes providing the engineer copilot interface, telemetry inspector, and client/server integration.
- **Amazon Bedrock RAG Pipeline (`backend/`, `frontend/src/lib/rag/`)**: Retrieval-Augmented Generation workflow combining hybrid retrieval and Amazon Bedrock inference via serverless backend handlers (`backend/functions/chat`, `backend/functions/metrics`) and runbook retrieval logic.
- **S3 Vector Store (`infra/`, `data/`)**: Amazon S3-backed storage for indexed runbook chunks and embeddings/vector retrieval artifacts used to ground Bedrock responses.

## What it does

- Retrieves against a 21-chunk AWS runbook corpus (EKS/EMR, IAM, Lambda, Bedrock, S3/VPC) built from `data/runbooks/*.md`.
- Hybrid scorer: BM25 with an exact error-code boost, plus a dense scorer (Amazon Titan Embed Text v2 offline; a TF-IDF cosine proxy when the app runs without AWS credentials). Fused by rank with RRF (k=60), not raw score.
- Confidence is derived from **raw BM25 / vector scores and query-term coverage**, not RRF rank. Low confidence skips Bedrock entirely and returns a structured domain checklist with `guardrailTriggered: true`.
- Generation: Claude Haiku 4.5 on Amazon Bedrock via the Cross-Region Inference Profile `us.anthropic.claude-haiku-4-5-20251001-v1:0`. Any SDK/network error logs `[copilot] Bedrock error: { name, status, message, modelId, region }` and falls back to synthesising from retrieved excerpts — the API never returns 500.
- Every response carries typed telemetry: retrieval ms, generation ms, total ms, input/output tokens, estimated USD, confidence, guardrail state, mode, service filter.

## Architecture

```mermaid
flowchart LR
    Q["POST /api/copilot<br/>query + serviceFilter + mode"] --> R["Hybrid Retriever"]

    subgraph R["Hybrid Retriever"]
        direction TB
        B["BM25 scorer<br/>(exact error-code boost)"]
        V["Vector scorer<br/>(Titan offline / TF-IDF proxy)"]
        F["RRF fuse (k=60)<br/>rank-only, zero-score safe"]
        P["Trailing citation prune<br/>(raw floor + top-1 ratio)"]
        B --> F
        V --> F
        F --> P
    end

    R --> G{"Confidence<br/>(raw-score + coverage)"}
    G -->|low / 0 chunks| OOD["OOD guardrail<br/>no Bedrock call"]
    G -->|medium / high| BR["Claude Haiku 4.5<br/>(Cross-Region Inference Profile)"]
    BR -.->|SDK error| FB["Local excerpt synthesis<br/>+ structured log"]
    OOD --> OUT["answer · citations[] · telemetry"]
    BR --> OUT
    FB --> OUT
```

## Benchmark

18 golden queries across `exact-error` (6), `semantic-symptom` (6), and `architecture` (6). Reproduce with `python3 scripts/evaluate_retrieval.py`.

| Mode | Hit@3 | MRR | Avg latency |
|---|---|---|---|
| Vector (TF-IDF proxy) | 100% | 0.9167 | 16.60 ms |
| BM25 | 100% | 0.9352 | 1.31 ms |
| Hybrid RRF | 100% | 0.9352 | 17.44 ms |

BM25 ties Hybrid on this corpus because every expected chunk carries its exact error code in metadata — exact-token lookup is already near-ceiling. The dense scorer earns its keep on paraphrased symptoms and architecture questions where no error code appears; the hybrid fuse keeps BM25's precision while covering that long tail. All three modes hit MRR 1.0 per category.

## Engineering notes

- **Zero-score RRF confidence bug.** The original scorer assigned RRF ranks to every chunk, so a purely-zero chunk could be ranked #1 and pulled through to `high` confidence. Fix: assign BM25/vector ranks only to chunks with `bm25Score > 0` or `vectorScore >= MIN_VECTOR_SCORE`, and derive confidence from raw scores + unique-token coverage instead of RRF position. See `frontend/src/lib/rag/hybrid-retriever.ts` (`computeConfidence`, `pruneTrailing`).
- **OOD hard gate.** Low-confidence or zero-citation queries never reach Bedrock. The API returns a supported-domain list with `inputTokens = 0`, `estimatedCostUsd = 0`, `guardrailTriggered = true` — no spend, no hallucination surface. See `frontend/src/app/api/copilot/route.ts` (`buildLowConfidenceAnswer`).
- **Bedrock error observability.** Earlier the Bedrock try/catch swallowed errors as "graceful degradation", so expired credentials and wrong model ARNs were invisible. Switched to a structured log line in the catch while keeping the user-visible fallback. Operators see root cause in CloudWatch; users still get an answer.
- **Cross-Region Inference Profile gotcha.** Regional `InvokeModel` on `anthropic.claude-haiku-4-5-20251001` returns 400 — Haiku 4.5 is only reachable through the `us.` inference-profile ID. The IAM policy must grant `bedrock:InvokeModel` on both the foundation-model ARN and the inference-profile ARN (the latter includes the account ID).

## Repository layout

```
frontend/                              # Next.js 16 App Router
  src/app/api/copilot/route.ts         # Hybrid RAG + Bedrock Haiku 4.5
  src/app/api/benchmarks/route.ts      # Serves data/eval/benchmark_results.json
  src/lib/rag/{bm25,hybrid-retriever}.ts
  src/lib/runbooks/{schema,parser}.ts
  src/lib/types/copilot.ts
data/
  runbooks/*.md                        # 5 curated AWS runbooks (21 chunks)
  index/chunks_index.json              # Prebuilt sparse BM25 index
  eval/golden_qa.json                  # 18 golden queries
  eval/benchmark_results.json          # Latest Hit@3 / MRR / latency
scripts/
  build_runbook_index.py               # Rebuilds data/index/chunks_index.json
  evaluate_retrieval.py                # Runs golden QA, writes benchmark_results.json
infra/                                 # Terraform — legacy Lambda stack, not wired to the frontend
backend/                               # AWS SAM — legacy Lambda stack, not wired to the frontend
```

## Run it

```bash
cp frontend/.env.local.example frontend/.env.local   # fill AWS vars if you want live Bedrock
cd frontend && npm install && npm run dev
```

Without AWS credentials the app still runs: retrieval uses the prebuilt index with a TF-IDF proxy and `/api/copilot` returns an excerpt-synthesised answer. With credentials, Bedrock generates the cited response.

Smoke tests:
```bash
# in-domain
curl -s localhost:3000/api/copilot -XPOST -H 'Content-Type: application/json' \
  -d '{"query":"EKS pod CrashLoopBackOff with AccessDeniedException on S3","retrievalMode":"hybrid"}' | jq

# out-of-domain — expect guardrailTriggered: true, inputTokens: 0
curl -s localhost:3000/api/copilot -XPOST -H 'Content-Type: application/json' \
  -d '{"query":"best sourdough bread recipe","retrievalMode":"hybrid"}' | jq
```

Rebuild index: `python3 scripts/build_runbook_index.py`
Re-run benchmark: `python3 scripts/evaluate_retrieval.py`

Pre-PR checks (run from `frontend/`): `npm run lint && npx tsc --noEmit && npm run build`.

## Required env

| Var | Purpose |
|---|---|
| `AWS_REGION` | Region hosting the Bedrock inference profile (e.g. `us-east-1`). |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Credentials with `bedrock:InvokeModel`. Optional — omitting them triggers the local fallback. |
| `BEDROCK_MODEL_ID` | Defaults to `us.anthropic.claude-haiku-4-5-20251001-v1:0`. Must be a `us.` inference-profile ID. |

Deployment walkthrough: [DEPLOY.md](DEPLOY.md).

## API

| Method | Path | Notes |
|---|---|---|
| `POST` | `/api/copilot` | Request/response types: `frontend/src/lib/types/copilot.ts`. |
| `GET`  | `/api/benchmarks` | Returns `data/eval/benchmark_results.json` verbatim. |

Runbook content is distilled from public AWS documentation. Each chunk carries a `referenceUrl` to its source.
