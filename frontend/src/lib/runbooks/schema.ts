export type Service = "eks-emr" | "iam" | "lambda" | "bedrock" | "s3-vpc";
export type DocType = "runbook" | "architecture" | "cost-optimization";
export type Severity = "critical" | "high" | "medium";

export interface RunbookChunk {
  id: string;
  title: string;
  service: Service;
  errorCodes: string[];
  docType: DocType;
  severity: Severity;
  referenceUrl: string;
  text: string;
}

export interface BM25Index {
  chunks: RunbookChunk[];
  termFrequencies: Record<string, number[]>;
  documentFrequencies: Record<string, number>;
  avgDocLength: number;
}
