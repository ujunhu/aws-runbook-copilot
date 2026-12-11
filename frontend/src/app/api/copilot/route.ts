import { NextRequest, NextResponse } from "next/server";
import type {
  CopilotRequest,
  CopilotResponse,
  CitationItem,
  CopilotTelemetry,
} from "@/lib/types/copilot";
import { hybridRetrieve } from "@/lib/rag/hybrid-retriever";
import type { ScoredChunk } from "@/lib/rag/hybrid-retriever";

const VALID_SERVICES = ["all", "eks-emr", "iam", "lambda", "bedrock", "s3-vpc"] as const;
const VALID_MODES = ["hybrid", "vector", "bm25"] as const;

// Haiku pricing per 1K tokens (USD)
const HAIKU_INPUT_COST_PER_1K = 0.00025;
const HAIKU_OUTPUT_COST_PER_1K = 0.00125;

function computeCost(inputTokens: number, outputTokens: number): number {
  return (
    (inputTokens / 1000) * HAIKU_INPUT_COST_PER_1K +
    (outputTokens / 1000) * HAIKU_OUTPUT_COST_PER_1K
  );
}

/**
 * Strip markdown heading syntax, collapse excess blank lines, and truncate at a
 * sentence or word boundary — never mid-word.
 *
 * When `title` is provided, any leading Markdown heading whose text matches
 * `title` (case-insensitive) is stripped to avoid duplicate titles in fallback
 * answers.
 *
 * Post-condition: (result.match(/```/g) ?? []).length % 2 === 0
 */
function sanitizeExcerpt(text: string, maxLength: number, title?: string): string {
  let content = text;

  // Strip leading heading that duplicates the chunk title
  if (title) {
    const normalizedTitle = title.trim().toLowerCase();
    content = content.replace(/^#{1,6}\s+(.+?)\r?\n+/, (match, headingText: string) =>
      headingText.trim().toLowerCase() === normalizedTitle ? "" : match
    );
  }

  const cleaned = content
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const balanceFences = (s: string): string => {
    const count = (s.match(/```/g) ?? []).length;
    return count % 2 !== 0 ? s + "\n```" : s;
  };

  if (cleaned.length <= maxLength) return balanceFences(cleaned);

  const limited = cleaned.substring(0, maxLength);

  // Prefer last sentence terminator (. ! ?) followed by whitespace or at boundary
  let sentenceEndIdx = -1;
  for (let i = limited.length - 1; i >= 0; i--) {
    const ch = limited[i];
    if (ch === "." || ch === "!" || ch === "?") {
      const next = limited[i + 1];
      if (next === undefined || /\s/.test(next)) {
        sentenceEndIdx = i;
        break;
      }
    }
  }

  let truncated: string;

  if (sentenceEndIdx + 1 >= maxLength * 0.5) {
    truncated = cleaned.substring(0, sentenceEndIdx + 1).trim();
  } else {
    // Fall back to last whitespace boundary
    let wsIdx = -1;
    for (let i = limited.length - 1; i >= 0; i--) {
      if (/\s/.test(limited[i])) {
        wsIdx = i;
        break;
      }
    }

    if (wsIdx <= 0) {
      // Single long token with no preceding whitespace — strip partial backticks before "..."
      const base = limited.trim().replace(/(?<!`)`{1,2}$/, "");
      truncated = base + "...";
    } else {
      const base = limited.substring(0, wsIdx).replace(/[,;:!?]+$/, "").trim().replace(/(?<!`)`{1,2}$/, "");
      truncated = base + "...";
    }
  }

  // Trim trailing partial fence tokens (1–2 backticks) for the sentence-boundary path
  truncated = truncated.replace(/(?<!`)`{1,2}$/, "");

  return balanceFences(truncated);
}

function buildCitations(chunks: ScoredChunk[]): CitationItem[] {
  return chunks.map((sc, idx) => ({
    index: idx + 1,
    chunkId: sc.chunk.id,
    title: sc.chunk.title,
    service: sc.chunk.service,
    docType: sc.chunk.docType,
    severity: sc.chunk.severity,
    errorCodes: sc.chunk.errorCodes,
    excerpt: sanitizeExcerpt(sc.chunk.text, 300),
    referenceUrl: sc.chunk.referenceUrl,
    bm25Score: sc.bm25Score,
    vectorScore: sc.vectorScore,
    rrfScore: sc.rrfScore,
  }));
}

function buildFallbackAnswer(query: string, chunks: ScoredChunk[]): string {
  if (chunks.length === 0) {
    return "No relevant runbook sections were found for your query.";
  }

  // Strip outer quotes to avoid ""query"" double-quoting
  const displayQuery = query.replace(/^["']+|["']+$/g, "");

  const excerpts = chunks
    .slice(0, 3)
    .map(
      (sc, i) =>
        `[${i + 1}] **${sc.chunk.title}** (${sc.chunk.service})\n${sanitizeExcerpt(sc.chunk.text, 400, sc.chunk.title)}`
    )
    .join("\n\n");

  return (
    `Based on the retrieved runbook sections for "${displayQuery}":\n\n` +
    excerpts +
    "\n\n*Note: AWS Bedrock was unavailable; this answer is synthesized directly from runbook excerpts.*"
  );
}

function buildLowConfidenceAnswer(): string {
  return [
    "No verified AWS runbook or architecture document matched your query with sufficient confidence.",
    "",
    "**Supported domains:**",
    "- EKS & EMR on EKS (pod failures, IRSA, Karpenter, CoreDNS)",
    "- IAM & Security (cross-account AssumeRole, KMS, SCPs, OIDC federation)",
    "- Lambda & Serverless (throttling, VPC cold starts, SQS poison pills, timeout tuning)",
    "- Amazon Bedrock & GenAI (throttling, IAM permissions, RAG optimization, Knowledge Bases)",
    "- S3 & VPC Networking (bucket policies, gateway endpoints, NAT Gateway costs, cross-account access)",
    "",
    "**Escalation checklist:**",
    "1. Check CloudWatch Logs and AWS CloudTrail for specific error codes.",
    "2. Review the AWS Service Health Dashboard for active incidents.",
    "3. Open an AWS Support case if the issue persists.",
    "4. Try rephrasing your query with specific AWS error codes (e.g. `AccessDeniedException`, `CrashLoopBackOff`).",
  ].join("\n");
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const totalStart = Date.now();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { query, serviceFilter, retrievalMode } = body as Partial<CopilotRequest>;

  if (!query || typeof query !== "string" || query.trim().length === 0) {
    return NextResponse.json({ error: "query must be a non-empty string" }, { status: 400 });
  }
  if (query.length > 1000) {
    return NextResponse.json(
      { error: "query must be 1000 characters or fewer" },
      { status: 400 }
    );
  }

  const resolvedService = serviceFilter ?? "all";
  if (!VALID_SERVICES.includes(resolvedService as (typeof VALID_SERVICES)[number])) {
    return NextResponse.json(
      { error: `serviceFilter must be one of: ${VALID_SERVICES.join(", ")}` },
      { status: 400 }
    );
  }

  const resolvedMode = retrievalMode ?? "hybrid";
  if (!VALID_MODES.includes(resolvedMode as (typeof VALID_MODES)[number])) {
    return NextResponse.json(
      { error: `retrievalMode must be one of: ${VALID_MODES.join(", ")}` },
      { status: 400 }
    );
  }

  // --- Retrieval ---
  const retrieval = await hybridRetrieve({
    query: query.trim(),
    serviceFilter: resolvedService,
    mode: resolvedMode,
    topK: 5,
  });

  // --- Out-of-domain guardrail: low confidence OR zero citations ---
  if (retrieval.confidence === "low" || retrieval.chunks.length === 0) {
    const telemetry: CopilotTelemetry = {
      retrievalMs: retrieval.retrievalMs,
      generationMs: 0,
      totalMs: Date.now() - totalStart,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      confidence: "low",
      guardrailTriggered: true,
      retrievalMode: resolvedMode,
      serviceFilter: resolvedService,
    };

    const response: CopilotResponse = {
      answer: buildLowConfidenceAnswer(),
      citations: [],
      telemetry,
    };

    return NextResponse.json(response);
  }

  const citations = buildCitations(retrieval.chunks);

  // --- Build context for Bedrock ---
  const contextBlocks = retrieval.chunks
    .map(
      (sc, i) =>
        `[${i + 1}] Title: ${sc.chunk.title}\nService: ${sc.chunk.service}\nError Codes: ${sc.chunk.errorCodes.join(", ") || "N/A"}\nReference: ${sc.chunk.referenceUrl}\n\n${sc.chunk.text}`
    )
    .join("\n\n---\n\n");

  const systemPrompt = `You are an AWS Cloud Incident & Architecture Copilot. Answer the user's question strictly based on the retrieved runbook context provided below. Do not invent information not present in the context.

Structure your answer in exactly three sections and always complete all three within the token budget:
1. **Root Cause Analysis** — explain the likely root cause based on the context.
2. **Remediation** — provide either an AWS CLI command OR a Terraform snippet (not both) with specific steps, using inline citations like [1], [2]. Keep this section concise; do not duplicate full boilerplate for multiple tools.
3. **Verification** — steps to confirm the fix and prevent recurrence.

Always cite sources inline as [1], [2], etc., corresponding to the retrieved chunks. You must complete all three sections, including the Verification section, without truncation.

Retrieved Context:
${contextBlocks}`;

  const userMessage = query.trim();

  const modelId =
    process.env.BEDROCK_MODEL_ID ?? "us.anthropic.claude-haiku-4-5-20251001-v1:0";
  const region = process.env.AWS_REGION ?? "us-east-1";

  const generationStart = Date.now();
  let answer: string;
  let inputTokens = 0;
  let outputTokens = 0;
  let guardrailTriggered = false;

  try {
    const { BedrockRuntimeClient, InvokeModelCommand } =
      await import("@aws-sdk/client-bedrock-runtime");

    const client = new BedrockRuntimeClient({ region });

    const payload = {
      anthropic_version: "bedrock-2023-05-31",
      max_tokens: 2048,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    };

    const command = new InvokeModelCommand({
      modelId,
      contentType: "application/json",
      accept: "application/json",
      body: JSON.stringify(payload),
    });

    const result = await client.send(command);
    const responseBody = JSON.parse(new TextDecoder().decode(result.body)) as {
      content: Array<{ type: string; text: string }>;
      usage?: { input_tokens: number; output_tokens: number };
    };

    answer = responseBody.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("");

    inputTokens = responseBody.usage?.input_tokens ?? 0;
    outputTokens = responseBody.usage?.output_tokens ?? 0;
  } catch (err: unknown) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number }; message?: string };
    const name = e?.name ?? "UnknownError";
    const status = e?.$metadata?.httpStatusCode;
    const message = e?.message ?? String(err);
    console.error("[copilot] Bedrock error:", { name, status, message, modelId, region });
    answer = buildFallbackAnswer(query.trim(), retrieval.chunks);
    guardrailTriggered = false;
  }

  const generationMs = Date.now() - generationStart;

  const telemetry: CopilotTelemetry = {
    retrievalMs: retrieval.retrievalMs,
    generationMs,
    totalMs: Date.now() - totalStart,
    inputTokens,
    outputTokens,
    estimatedCostUsd: computeCost(inputTokens, outputTokens),
    confidence: retrieval.confidence,
    guardrailTriggered,
    retrievalMode: resolvedMode,
    serviceFilter: resolvedService,
  };

  const response: CopilotResponse = {
    answer,
    citations,
    telemetry,
  };

  return NextResponse.json(response);
}
