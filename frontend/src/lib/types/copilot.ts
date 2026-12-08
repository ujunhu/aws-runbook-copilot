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

export interface CopilotRequest {
  query: string;
  serviceFilter?: string;
  retrievalMode?: "hybrid" | "vector" | "bm25";
}
