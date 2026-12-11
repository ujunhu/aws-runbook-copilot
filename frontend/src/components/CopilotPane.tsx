"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import type { CopilotResponse, CitationItem } from "@/lib/types/copilot";

interface CopilotPaneProps {
  onResult: (result: CopilotResponse) => void;
  onLoading: (loading: boolean) => void;
}

type ServiceFilter = "all" | "eks-emr" | "iam" | "lambda" | "bedrock" | "s3-vpc";
type RetrievalMode = "hybrid" | "vector" | "bm25";

const SERVICE_OPTIONS: { label: string; value: ServiceFilter }[] = [
  { label: "All", value: "all" },
  { label: "EKS/EMR", value: "eks-emr" },
  { label: "IAM", value: "iam" },
  { label: "Lambda", value: "lambda" },
  { label: "Bedrock", value: "bedrock" },
  { label: "S3/VPC", value: "s3-vpc" },
];

const MODE_OPTIONS: { label: string; value: RetrievalMode }[] = [
  { label: "Hybrid RRF", value: "hybrid" },
  { label: "Vector Only", value: "vector" },
  { label: "BM25 Only", value: "bm25" },
];

const SAMPLE_PROMPTS = [
  "EKS pod stuck in CrashLoopBackOff with IRSA AccessDeniedException on S3",
  "How to handle Bedrock 503 UNAVAILABLE and ThrottlingException in production?",
  "Lambda cold starts spiking inside VPC with ENI limit errors",
  "Cross-account S3 access failing despite bucket policy allowing role",
];

/** Render markdown-lite: bold, inline code, code blocks, ### headers */
function renderMarkdown(text: string): React.ReactNode[] {
  const lines = text.split("\n");
  const nodes: React.ReactNode[] = [];
  let codeBlockLines: string[] = [];
  let inCodeBlock = false;
  let keyIdx = 0;

  const flushCodeBlock = () => {
    nodes.push(
      <pre
        key={keyIdx++}
        className="text-xs p-3 rounded-lg overflow-x-auto my-2 font-mono"
        style={{
          background: "var(--bg-input)",
          border: "1px solid var(--border)",
          color: "var(--accent-green)",
        }}
      >
        {codeBlockLines.join("\n")}
      </pre>
    );
    codeBlockLines = [];
    inCodeBlock = false;
  };

  const renderInline = (line: string, key: number): React.ReactNode => {
    // Precedence: inline code first, then bold (**), then italic (*)
    const parts = line.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g);
    return (
      <span key={key}>
        {parts.map((part, i) => {
          if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
            return (
              <code
                key={i}
                className="text-xs px-1 py-0.5 rounded font-mono"
                style={{
                  background: "var(--bg-input)",
                  color: "var(--accent-orange)",
                  border: "1px solid var(--border)",
                }}
              >
                {part.slice(1, -1)}
              </code>
            );
          }
          if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
            return (
              <strong key={i} style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                {part.slice(2, -2)}
              </strong>
            );
          }
          if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
            return (
              <em key={i} style={{ color: "var(--text-primary)" }}>
                {part.slice(1, -1)}
              </em>
            );
          }
          return part;
        })}
      </span>
    );
  };

  for (const line of lines) {
    if (line.startsWith("```")) {
      if (inCodeBlock) {
        flushCodeBlock();
      } else {
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      // A new citation line encountered inside an unclosed code block — flush first
      if (/^\[\d+\]\s/.test(line)) {
        flushCodeBlock();
        // fall through to render this line as normal prose
      } else {
        codeBlockLines.push(line);
        continue;
      }
    }

    if (line.startsWith("### ")) {
      nodes.push(
        <h3
          key={keyIdx++}
          className="text-sm font-semibold mt-3 mb-1"
          style={{ color: "var(--accent-blue)" }}
        >
          {renderInline(line.slice(4), keyIdx++)}
        </h3>
      );
    } else if (line.startsWith("## ")) {
      nodes.push(
        <h2
          key={keyIdx++}
          className="text-sm font-semibold mt-3 mb-1"
          style={{ color: "var(--accent-blue)" }}
        >
          {renderInline(line.slice(3), keyIdx++)}
        </h2>
      );
    } else if (line.startsWith("# ")) {
      nodes.push(
        <h1
          key={keyIdx++}
          className="text-base font-bold mt-4 mb-2"
          style={{ color: "var(--accent-blue)" }}
        >
          {renderInline(line.slice(2), keyIdx++)}
        </h1>
      );
    } else if (line.startsWith("**") && line.endsWith("**") && line.length > 4) {
      // Standalone bold line — treat as a subheader
      nodes.push(
        <p key={keyIdx++} className="mt-2 mb-0.5">
          {renderInline(line, keyIdx++)}
        </p>
      );
    } else if (line.trim() === "") {
      nodes.push(<div key={keyIdx++} className="h-2" />);
    } else {
      nodes.push(
        <p key={keyIdx++} className="leading-relaxed">
          {renderInline(line, keyIdx++)}
        </p>
      );
    }
  }

  // Flush any unclosed code block at end of input
  if (inCodeBlock) {
    flushCodeBlock();
  }

  return nodes;
}

function ConfidenceBadge({ confidence }: { confidence: "high" | "medium" | "low" }) {
  const colorMap: Record<string, string> = {
    high: "var(--accent-green)",
    medium: "#facc15",
    low: "#f87171",
  };
  return (
    <span
      className="text-xs px-2 py-0.5 rounded-full font-mono uppercase"
      style={{
        border: `1px solid ${colorMap[confidence]}`,
        color: colorMap[confidence],
      }}
    >
      {confidence} confidence
    </span>
  );
}

function SeverityBadge({ severity }: { severity: "critical" | "high" | "medium" }) {
  const colorMap: Record<string, string> = {
    critical: "#f87171",
    high: "#fb923c",
    medium: "#facc15",
  };
  return (
    <span
      className="text-xs px-1.5 py-0.5 rounded font-mono uppercase"
      style={{
        border: `1px solid ${colorMap[severity]}`,
        color: colorMap[severity],
      }}
    >
      {severity}
    </span>
  );
}

function ServiceBadge({ service }: { service: CitationItem["service"] }) {
  return (
    <span
      className="text-xs px-1.5 py-0.5 rounded font-mono uppercase"
      style={{
        border: "1px solid var(--accent-blue)",
        color: "var(--accent-blue)",
      }}
    >
      {service}
    </span>
  );
}

function CitationCard({ citation }: { citation: CitationItem }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      className="rounded-lg p-3 text-xs"
      style={{
        background: "var(--bg-input)",
        border: "1px solid var(--border)",
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className="font-mono font-semibold"
            style={{ color: "var(--accent-orange)" }}
          >
            [{citation.index}]
          </span>
          <ServiceBadge service={citation.service} />
          <SeverityBadge severity={citation.severity} />
          <span
            className="font-medium truncate max-w-[200px]"
            style={{ color: "var(--text-primary)" }}
          >
            {citation.title}
          </span>
        </div>
        <button
          onClick={() => setExpanded((e) => !e)}
          className="flex-shrink-0 text-xs underline"
          style={{ color: "var(--text-muted)" }}
        >
          {expanded ? "less" : "more"}
        </button>
      </div>

      {citation.errorCodes.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2">
          {citation.errorCodes.map((code) => (
            <code
              key={code}
              className="px-1 rounded font-mono"
              style={{
                background: "var(--bg-message)",
                color: "var(--accent-orange)",
                border: "1px solid var(--border)",
              }}
            >
              {code}
            </code>
          ))}
        </div>
      )}

      {expanded && (
        <div className="mt-2 space-y-1">
          <p
            className="leading-relaxed"
            style={{ color: "var(--text-muted)" }}
          >
            {citation.excerpt}
          </p>
          {citation.referenceUrl && (
            <a
              href={citation.referenceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline block mt-1 truncate"
              style={{ color: "var(--accent-blue)" }}
            >
              {citation.referenceUrl}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export default function CopilotPane({ onResult, onLoading }: CopilotPaneProps) {
  const [query, setQuery] = useState("");
  const [serviceFilter, setServiceFilter] = useState<ServiceFilter>("all");
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>("hybrid");
  const [result, setResult] = useState<CopilotResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (result) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [result]);

  const submit = useCallback(
    async (q: string) => {
      const trimmed = q.trim();
      if (!trimmed || loading) return;

      setQuery("");
      setError(null);
      setLoading(true);
      onLoading(true);
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }

      try {
        const res = await fetch("/api/copilot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: trimmed,
            serviceFilter: serviceFilter === "all" ? undefined : serviceFilter,
            retrievalMode,
          }),
        });

        const data = (await res.json()) as CopilotResponse & { error?: string };

        if (!res.ok) {
          setError((data as { error?: string }).error ?? `Error ${res.status}`);
          return;
        }

        setResult(data);
        onResult(data);
      } catch {
        setError("Network error — check your connection.");
      } finally {
        setLoading(false);
        onLoading(false);
        setTimeout(() => textareaRef.current?.focus(), 50);
      }
    },
    [loading, serviceFilter, retrievalMode, onResult, onLoading]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit(query);
    }
  };

  return (
    <div
      className="flex flex-col h-full"
      style={{ borderRight: "1px solid var(--border)" }}
    >
      {/* Controls bar */}
      <div
        className="flex-shrink-0 px-4 py-3 space-y-2"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        {/* Service filter pills */}
        <div className="flex flex-wrap gap-1.5">
          {SERVICE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => setServiceFilter(opt.value)}
              className="text-xs px-2.5 py-1 rounded-full transition-colors"
              style={
                serviceFilter === opt.value
                  ? {
                      background: "var(--accent-orange)",
                      color: "#000",
                      fontWeight: 600,
                    }
                  : {
                      background: "var(--bg-message)",
                      border: "1px solid var(--border)",
                      color: "var(--text-muted)",
                    }
              }
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Retrieval mode selector */}
        <div className="flex gap-1.5">
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => setRetrievalMode(opt.value)}
              className="text-xs px-2.5 py-1 rounded transition-colors font-mono"
              style={
                retrievalMode === opt.value
                  ? {
                      background: "var(--bg-input)",
                      border: "1px solid var(--accent-blue)",
                      color: "var(--accent-blue)",
                    }
                  : {
                      background: "var(--bg-message)",
                      border: "1px solid var(--border)",
                      color: "var(--text-muted)",
                    }
              }
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable response area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Sample prompts — only when no result */}
        {!result && !loading && (
          <div className="flex flex-col items-center justify-center h-full gap-5 fade-in">
            <div className="text-center">
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center text-xl font-bold mx-auto mb-3"
                style={{ background: "var(--accent-orange)", color: "#000" }}
              >
                JW
              </div>
              <p className="font-semibold text-sm" style={{ color: "var(--text-primary)" }}>
                AWS Incident &amp; Architecture Copilot
              </p>
              <p className="text-xs mt-1" style={{ color: "var(--text-muted)" }}>
                Hybrid RAG · BM25 + Titan Vector · RRF fusion
              </p>
            </div>
            <div className="flex flex-col gap-2 w-full max-w-lg">
              {SAMPLE_PROMPTS.map((p) => (
                <button
                  key={p}
                  onClick={() => submit(p)}
                  className="text-left text-xs px-3 py-2.5 rounded-lg transition-colors"
                  style={{
                    background: "var(--bg-message)",
                    border: "1px solid var(--border)",
                    color: "var(--text-muted)",
                  }}
                  onMouseEnter={(e) => {
                    (e.currentTarget as HTMLElement).style.borderColor =
                      "var(--accent-orange)";
                    (e.currentTarget as HTMLElement).style.color =
                      "var(--text-primary)";
                  }}
                  onMouseLeave={(e) => {
                    (e.currentTarget as HTMLElement).style.borderColor =
                      "var(--border)";
                    (e.currentTarget as HTMLElement).style.color =
                      "var(--text-muted)";
                  }}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Loading */}
        {loading && (
          <div className="flex items-center gap-3 fade-in p-4">
            <div className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="w-2 h-2 rounded-full"
                  style={{
                    background: "var(--accent-orange)",
                    animation: `pulse-dot 1.2s ease-in-out ${i * 0.2}s infinite`,
                  }}
                />
              ))}
            </div>
            <span className="text-sm" style={{ color: "var(--text-muted)" }}>
              Retrieving from knowledge base…
            </span>
          </div>
        )}

        {/* Error */}
        {error && (
          <div
            className="rounded-lg px-4 py-3 text-sm fade-in"
            style={{
              background: "#1f1113",
              border: "1px solid #7f1d1d",
              color: "#fca5a5",
            }}
          >
            {error}
          </div>
        )}

        {/* Result */}
        {result && !loading && (
          <div className="space-y-4 fade-in">
            {/* Confidence + guardrail badges */}
            <div className="flex items-center gap-2 flex-wrap">
              <ConfidenceBadge confidence={result.telemetry.confidence} />
              {result.telemetry.guardrailTriggered && (
                <span
                  className="text-xs px-2 py-0.5 rounded-full"
                  style={{
                    background: "#1f1113",
                    border: "1px solid #f87171",
                    color: "#f87171",
                  }}
                >
                  Guardrail triggered — out-of-domain query
                </span>
              )}
              <span
                className="text-xs font-mono"
                style={{ color: "var(--text-muted)" }}
              >
                {result.telemetry.retrievalMode} mode
              </span>
            </div>

            {/* Answer */}
            <div
              className="text-sm leading-relaxed"
              style={{ color: "var(--text-primary)" }}
            >
              {renderMarkdown(result.answer)}
            </div>

            {/* Citations */}
            {result.citations.length > 0 && (
              <div className="space-y-2">
                <p
                  className="text-xs font-semibold uppercase tracking-wide"
                  style={{ color: "var(--text-muted)" }}
                >
                  Source Citations ({result.citations.length})
                </p>
                {result.citations.map((c) => (
                  <CitationCard key={c.chunkId} citation={c} />
                ))}
              </div>
            )}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Input area */}
      <div
        className="flex-shrink-0 p-3 flex gap-2 items-end"
        style={{
          borderTop: "1px solid var(--border)",
          background: "var(--bg-panel)",
        }}
      >
        <textarea
          ref={textareaRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Describe your AWS incident or architecture question…"
          rows={1}
          disabled={loading}
          className="flex-1 resize-none rounded-xl px-4 py-2.5 text-sm outline-none"
          style={{
            background: "var(--bg-input)",
            border: "1px solid var(--border)",
            color: "var(--text-primary)",
            lineHeight: "1.5",
            maxHeight: "120px",
          }}
          onFocus={(e) => (e.target.style.borderColor = "var(--accent-orange)")}
          onBlur={(e) => (e.target.style.borderColor = "var(--border)")}
          onInput={(e) => {
            const t = e.target as HTMLTextAreaElement;
            t.style.height = "auto";
            t.style.height = `${Math.min(t.scrollHeight, 120)}px`;
          }}
        />
        <button
          onClick={() => submit(query)}
          disabled={loading || !query.trim()}
          className="w-10 h-10 rounded-xl flex items-center justify-center transition-opacity flex-shrink-0"
          style={{
            background: "var(--accent-orange)",
            color: "#000",
            opacity: loading || !query.trim() ? 0.4 : 1,
          }}
          aria-label="Send"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d="M2 21L23 12 2 3v7l15 2-15 2v7z" />
          </svg>
        </button>
      </div>
    </div>
  );
}
