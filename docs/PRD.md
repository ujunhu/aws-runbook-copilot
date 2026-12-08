# Product Requirements Document (PRD): AWS Cloud Incident & Architecture Copilot

## 1. Executive Summary

### 1.1 Background & Problem Statement
The current version of `ujunhu-portfolio` operates as an unstructured resume Q&A chatbot. Because a 1–2 page resume fits comfortably inside a modern LLM context window, simple resume retrieval does not demonstrate why Retrieval-Augmented Generation (RAG), hybrid indexing, guardrails, or retrieval observability are engineering necessities.

To align the portfolio with **Full-Stack AI Engineer**, **Cloud / DevOps Engineer**, and **Software Developer** roles, this upgrade pivots the application into a production-grade **AWS Cloud Incident & Architecture Copilot (Hybrid RAG + Observability Workbench)** paired with a scannable executive engineer header.

### 1.2 Core Value Proposition
1. **Domain Authenticity:** Grounded in curated AWS troubleshooting runbooks and architecture guides spanning EKS/EMR, IAM, Lambda, Amazon Bedrock, and S3/VPC networking—directly reflecting hands-on AWS Cloud Support and Amazon EMR on EKS workshop leadership experience.
2. **Production Hybrid RAG:** Replaces naive dense-only vector search with **Hybrid Retrieval (BM25 lexical search + Amazon Titan dense embeddings fused via Reciprocal Rank Fusion)**, service-level metadata pre-filtering, inline source citations, and confidence-based hallucination guardrails.
3. **Transparent Engineering Observability:** Exposes per-query retrieval breakdowns (`BM25`, `Vector`, `RRF` scores), end-to-end latency (`retrievalMs`, `generationMs`), token usage, estimated Bedrock USD cost, and offline Golden QA benchmark comparisons (`Vector` vs. `BM25` vs. `Hybrid RRF`) directly in the UI.

---

## 2. Existing Stack & Architectural Constraints

All new features must integrate cleanly into the existing `ujunhu-portfolio` architecture without introducing paid external vector databases:

- **Frontend Framework:** Next.js (App Router), React, TypeScript (strict), Tailwind CSS (deployed on Vercel).
- **LLM & Embeddings:** Amazon Bedrock — Claude Haiku (response generation) and Amazon Titan Embed Text v2 (dense embeddings).
- **Storage & Index:** Amazon S3 storing precomputed `.npz` vector embeddings alongside serialized lexical/metadata index (`chunks_index.json`), with automatic **local filesystem fallback** so local development, preview builds, and CI run reliably without live AWS credentials.
- **Infrastructure as Code:** Terraform & AWS SAM (`infra/` / `template.yaml` if present—preserve compatibility).
- **Directory Layout Rule:** Inspect the existing repository root (`src/app` vs. `app`, `src/lib` vs. `lib`) before creating files and strictly follow the established path convention.

---

## 3. System Architecture

```mermaid
flowchart TD
    subgraph Offline["Offline Ingestion & Evaluation Pipeline"]
        Docs["data/runbooks/*.md\n(Curated AWS Runbooks)"] --> Chunker["Metadata Parser & Section Chunker"]
        Chunker --> Embed["Amazon Titan Embed Text v2\n-> embeddings.npz"]
        Chunker --> Lexical["BM25 Tokenizer & Metadata\n-> chunks_index.json"]
        Embed & Lexical --> S3["Amazon S3 Bucket\n(+ Local Data Fallback)"]
        Golden["data/eval/golden_qa.json\n(18 Eval Queries)"] --> EvalScript["Evaluation Runner\n(Hit Rate@3, MRR, Latency)"]
        EvalScript --> BenchJSON["data/eval/benchmark_results.json"]
    end

    subgraph Online["Online Copilot Request Pipeline (/api/copilot)"]
        User["User Query + Service Filter + Mode"] --> Validate["Input Validation & Metadata Filter"]
        Validate --> BM25["BM25 Lexical Scorer\n(Exact Error Code Boost)"]
        Validate --> Vector["Cosine Vector Scorer\n(Titan Embeddings)"]
        BM25 & Vector --> RRF["Reciprocal Rank Fusion\n(RRF, k=60)"]
        RRF --> Gate{"Confidence Gate\n(top-1 threshold)"}
        Gate -->|"Low Confidence"| Guardrail["Guardrail Fallback\n(Structured Escalation Guidance)"]
        Gate -->|"Medium / High"| Bedrock["Amazon Bedrock (Claude Haiku)\nCited Diagnostic Generation"]
        Guardrail & Bedrock --> Response["JSON Payload:\nanswer + citations[] + telemetry"]
    end
```

---

## 4. Functional Requirements

### FR-1: Curated AWS Troubleshooting & Architecture Knowledge Base (`data/runbooks/`)
1. Create 5 structured markdown runbooks under `data/runbooks/`:
   - `eks-emr.md` (Pod `CrashLoopBackOff`, IRSA `AccessDeniedException`, EMR on EKS virtual cluster & Karpenter node provisioning failures, CoreDNS throttling)
   - `iam-security.md` (Cross-account AssumeRole `AccessDenied`, KMS key policy blocks, SCP explicit denies, OIDC federation trust errors)
   - `lambda-serverless.md` (`TooManyRequestsException` concurrency throttling, VPC ENI cold-start timeouts, SQS event-source mapping poison-pill retries)
   - `bedrock-genai.md` (`503 UNAVAILABLE` / `ThrottlingException` backoff architecture, IAM `bedrock:InvokeModel` permissions, RAG context window & token cost optimization)
   - `s3-vpc-networking.md` (`AccessDenied` on bucket policy vs. Block Public Access, VPC Gateway Endpoint routing failures, NAT Gateway cross-AZ data transfer spikes)
2. Each file must contain **3–4 realistic incident/architecture sections** (15–20 total chunks) with consistent frontmatter or structured headers:
   - `id` (unique slug, e.g., `eks-irsa-access-denied`)
   - `title`
   - `service` (`eks-emr` | `iam` | `lambda` | `bedrock` | `s3-vpc`)
   - `error_codes` (array of exact AWS error strings/codes)
   - `doc_type` (`runbook` | `architecture` | `cost-optimization`)
   - `severity` (`critical` | `high` | `medium`)
   - `reference_url` (official AWS documentation URL)
   - Structured body sections: **Symptoms**, **Root Cause**, **Diagnostic AWS CLI**, and **Remediation (Terraform / Config)**.
3. Implement a strongly typed parser/chunker utility (`runbooks/schema.ts` & `runbooks/parser.ts`) that loads, validates, and exports deterministic chunk objects.

### FR-2: Hybrid Retrieval Engine (BM25 + Dense Vector RRF + Metadata Filtering)
1. **Ingestion Pipeline Upgrade:**
   - Extend the existing ingestion script to parse `data/runbooks/*.md`, generate dense embeddings via Amazon Titan Embed Text v2 (`.npz`), and serialize a companion `chunks_index.json` containing chunk metadata, tokenized terms, document frequencies, and average document length for BM25.
   - Commit a prebuilt local snapshot (`data/index/chunks_index.json` and lightweight local vector fallback or deterministic lexical-semantic fallback when AWS credentials are unavailable) so the app works out-of-the-box in local dev and CI.
2. **Retrieval Engine (`rag/hybrid-retriever.ts`):**
   - Support three selectable modes: `hybrid` (default), `vector`, and `bm25`.
   - Apply metadata pre-filtering when `service` (`all` or specific service) or `doc_type` is provided.
   - **BM25 Scorer:** Standard Okapi BM25 ($k_1 = 1.5, b = 0.75$) with exact AWS error-code preservation (preserving PascalCase/camelCase and HTTP codes like `AccessDeniedException`, `CrashLoopBackOff`, `503`) and metadata field boosting (`error_codes` and `title`).
   - **Vector Scorer:** Cosine similarity against Titan embeddings.
   - **Reciprocal Rank Fusion (RRF):**
     $$\text{RRF}(d) = \frac{1}{60 + \text{rank}_{\text{bm25}}(d)} + \frac{1}{60 + \text{rank}_{\text{vector}}(d)}$$
   - Return top-$K$ (default $K=4$) ranked results with transparent per-chunk metrics: `bm25Score`, `vectorScore`, `rrfScore`, `bm25Rank`, `vectorRank`, and `finalRank`.
3. **Confidence Scoring:**
   - Classify retrieval quality into `high`, `medium`, or `low` based on top-1 RRF/similarity thresholds and lexical overlap.

### FR-3: Grounded Copilot API, Citations & Guardrails
1. **API Endpoints:**
   - Implement `/api/copilot` (`POST`) as the primary endpoint, and keep `/api/chat` backwards-compatible (either delegating to the same handler or preserving existing route contracts if referenced elsewhere).
2. **Input Validation:**
   - Validate request body (`query`: non-empty string, max 1,000 chars; `serviceFilter`: valid service enum or `"all"`; `retrievalMode`: `"hybrid" | "vector" | "bm25"`). Return `HTTP 400` with clear JSON error messages on invalid inputs.
3. **Low-Confidence Hallucination Guardrail:**
   - When confidence is `low` (e.g., unrelated query or insufficient match in AWS runbooks), **do not** invoke generative speculation. Return a structured guardrail response (`guardrailTriggered: true`) explaining that no verified AWS runbook matched the query, listing supported AWS domains, and providing an AWS Support escalation checklist.
4. **Grounded Generation & Inline Citations:**
   - Instruct Amazon Bedrock (Claude Haiku) via system prompt to answer strictly from the retrieved context chunks using three structured sections:
     1. **Root Cause Analysis**
     2. **Remediation (AWS CLI / Terraform)**
     3. **Verification & Prevention**
   - Require inline citation markers (`[1]`, `[2]`, etc.) mapped to the returned `citations` array.
5. **Typed Response Contract (`CopilotResponse`):**
   ```typescript
   export interface CitationItem {
     index: number;
     chunkId: string;
     title: string;
     service: "eks-emr" | "iam" | "lambda" | "bedrock" | "s3-vpc";
     docType: "runbook" | "architecture" | "cost-optimization";
     severity: "critical" | "high" | "medium";
     errorCodes: string[];
     excerpt: string;
     referenceUrl: string;
     bm25Score: number;
     vectorScore: number;
     rrfScore: number;
   }

   export interface CopilotTelemetry {
     retrievalMs: number;
     generationMs: number;
     totalMs: number;
     inputTokens: number;
     outputTokens: number;
     estimatedCostUsd: number;
     confidence: "high" | "medium" | "low";
     guardrailTriggered: boolean;
     retrievalMode: "hybrid" | "vector" | "bm25";
     serviceFilter: string;
   }

   export interface CopilotResponse {
     answer: string;
     citations: CitationItem[];
     telemetry: CopilotTelemetry;
   }
   ```

### FR-4: Portfolio Information Architecture (IA) & Dual-Pane Workbench UI
1. **Top Scannable Engineer Header:**
   - Compact, high-signal header tailored for technical recruiters (scannable in <10 seconds):
     - Name & Title: **Junhu Woo** — Full-Stack AI & Cloud Engineer
     - Key Credentials Badges: **AWS Cloud Support Intern**, **Amazon EMR on EKS Workshop Lead (WorldSkills Korea)**, **B.A. Applied Science & Technology + Marketing (GWU)**
     - Core Stack Pills: `Next.js`, `TypeScript`, `Python`, `AWS Bedrock`, `EKS / Kubernetes`, `Terraform`, `AWS SAM`
     - External Links: GitHub, LinkedIn, Resume / Contact triggers.
2. **Left Pane — Incident & Architecture Copilot:**
   - **Controls Bar:** Service filter pills (`All`, `EKS/EMR`, `IAM`, `Lambda`, `Bedrock`, `S3/VPC`) and Retrieval Mode selector (`Hybrid RRF`, `Vector Only`, `BM25 Only`).
   - **One-Click Sample Incident Prompts (4 presets):**
     1. *"EKS pod stuck in CrashLoopBackOff with IRSA AccessDeniedException on S3"*
     2. *"How to handle Bedrock 503 UNAVAILABLE and ThrottlingException in production?"*
     3. *"Lambda cold starts spiking inside VPC with ENI limit errors"*
     4. *"Cross-account S3 access failing despite bucket policy allowing role"*
   - **Response & Citations View:** Formatted markdown with copyable CLI/Terraform code blocks, clickable `[1]`, `[2]` citation chips, and expandable **Source Citation Cards** showing matched error codes and runbook excerpts.
3. **Right Pane — Live Retrieval & Benchmark Inspector:**
   - **Tab 1: `Live Telemetry`**
     - Per-chunk visual breakdown comparing `BM25`, `Vector`, and `RRF` scores.
     - Metrics cards: `Retrieval Latency (ms)`, `Bedrock Generation (ms)`, `Tokens (In / Out)`, `Est. Query Cost ($)`, and `Confidence / Guardrail Status` badge.
   - **Tab 2: `Benchmarks`**
     - Displays offline Golden QA evaluation metrics comparing `Vector Only` vs. `BM25 Only` vs. `Hybrid RRF` (`Hit Rate@3`, `MRR`, `Avg Retrieval Latency`).

### FR-5: Golden QA Evaluation Suite (`data/eval/`)
1. Create `data/eval/golden_qa.json` containing **18 curated evaluation queries** covering:
   - Exact error-code lookups (where BM25 excels)
   - Symptom-only / paraphrased architectural queries (where Dense Vector excels)
   - Multi-constraint incident queries (where Hybrid RRF outperforms both)
2. Each evaluation entry specifies `id`, `query`, `service`, `category` (`exact-error` | `semantic-symptom` | `architecture`), and `expected_chunk_ids`.
3. Provide an automated evaluation script (`scripts/evaluate_retrieval.ts` or `scripts/evaluate_retrieval.py`) that runs all 18 queries across `vector`, `bm25`, and `hybrid` modes, computes **Hit Rate@3**, **Mean Reciprocal Rank (MRR)**, and **Average Latency (ms)**, and writes the output to `data/eval/benchmark_results.json` for consumption by the UI `Benchmarks` tab.

### FR-6: Repository Documentation & Agent Conventions
1. Rewrite `README.md` with:
   - Mermaid system architecture diagram
   - Rationale for Hybrid Search (BM25 + Titan Vector RRF) over naive dense retrieval
   - Confidence guardrail and observability design
   - Golden QA benchmark summary table
   - Local development, ingestion, evaluation, and AWS deployment instructions
2. Create/update `CLAUDE.md` at the repository root documenting directory conventions, environment variables, local fallback behavior, and required verification commands.

---

## 5. Non-Functional Requirements & Guardrails

- **Zero-Crash Local & CI Execution:** When `AWS_ACCESS_KEY_ID` or live S3/Bedrock credentials are absent (e.g., during `npm run build` or local CI checks), the retrieval engine and API route must degrade gracefully using the committed `data/index/` snapshot and deterministic runbook synthesis fallback rather than throwing unhandled exceptions.
- **Type Safety & Code Quality:** Zero `any` types in new TypeScript modules; all shared API/UI contracts defined in dedicated type files.
- **Responsive Design:** Dual-pane workbench renders side-by-side on desktop (`lg:grid-cols-12`) and stacks cleanly on tablet/mobile viewports without horizontal overflow.

---

## 6. Phased Implementation Plan (For Autonomous Execution)

When decomposing this PRD into tasks, execute in the following dependency order:

1. **Phase 1 — Knowledge Base & Schema:** Create `data/runbooks/*.md` (5 files, 15–20 chunks) and typed parser/chunker utilities.
2. **Phase 2 — Hybrid Retrieval Engine:** Build BM25 scorer, cosine vector scorer, RRF rank fusion, confidence threshold logic, and prebuilt `data/index/` snapshot with S3 loader + local fallback.
3. **Phase 3 — Grounded Copilot API:** Implement `/api/copilot` with validation, low-confidence guardrail, Bedrock Claude cited prompting, and `CopilotResponse` telemetry.
4. **Phase 4 — Dual-Pane Workbench UI:** Refactor main page with the compact Engineer Profile Header, Left Copilot Pane (filters, presets, cited answers), and Right Telemetry Inspector Pane.
5. **Phase 5 — Golden QA Evaluation & Benchmarks Tab:** Add `data/eval/golden_qa.json`, evaluation runner script, `data/eval/benchmark_results.json`, and the UI `Benchmarks` tab.
6. **Phase 6 — Documentation:** Update `README.md` and `CLAUDE.md`.

---

## 7. Definition of Done (CI Verification Gate)

Every milestone and final PR must pass all of the following checks with exit code `0`:
1. `npm run lint`
2. `npx tsc --noEmit`
3. `npm run build`