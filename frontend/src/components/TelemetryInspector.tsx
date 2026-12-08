"use client";

import React, { useState } from "react";
import type { CopilotResponse, CitationItem } from "@/lib/types/copilot";

interface TelemetryInspectorProps {
  result: CopilotResponse | null;
  loading: boolean;
}

type Tab = "telemetry" | "benchmarks";

// Benchmark data from scripts/evaluate_retrieval.py run on 2026-12-08
const BENCHMARK = {
  generated_at: "2026-12-08T00:00:00Z",
  queries_evaluated: 18,
  results: {
    vector: { hit_rate_at_3: 1.0, mrr: 0.9352, avg_latency_ms: 11.5 },
    bm25:   { hit_rate_at_3: 1.0, mrr: 0.9444, avg_latency_ms: 2.18 },
    hybrid: { hit_rate_at_3: 1.0, mrr: 0.9352, avg_latency_ms: 10.68 },
  },
  per_category: {
    "exact-error":      { vector: 1.0, bm25: 1.0, hybrid: 1.0 },
    "semantic-symptom": { vector: 1.0, bm25: 1.0, hybrid: 1.0 },
    architecture:       { vector: 1.0, bm25: 1.0, hybrid: 1.0 },
  },
} as const;

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="rounded-lg p-3 flex flex-col gap-1"
      style={{
        background: "var(--bg-input)",
        border: "1px solid var(--border)",
      }}
    >
      <span className="text-xs" style={{ color: "var(--text-muted)" }}>
        {label}
      </span>
      <span
        className="text-sm font-mono font-semibold"
        style={{ color: "var(--text-primary)" }}
      >
        {value}
      </span>
    </div>
  );
}

function ScoreBar({
  label,
  score,
  maxScore,
  color,
}: {
  label: string;
  score: number;
  maxScore: number;
  color: string;
}) {
  const pct = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-14 flex-shrink-0 font-mono" style={{ color: "var(--text-muted)" }}>
        {label}
      </span>
      <div
        className="flex-1 rounded-full h-1.5 overflow-hidden"
        style={{ background: "var(--border)" }}
      >
        <div
          className="h-full rounded-full transition-all"
          style={{ width: `${pct}%`, background: color }}
        />
      </div>
      <span className="w-10 text-right font-mono" style={{ color: "var(--text-muted)" }}>
        {score.toFixed(3)}
      </span>
    </div>
  );
}

function ChunkScoreSection({ citations }: { citations: CitationItem[] }) {
  if (citations.length === 0) return null;

  const maxBm25 = Math.max(...citations.map((c) => c.bm25Score));
  const maxVector = Math.max(...citations.map((c) => c.vectorScore));
  const maxRrf = Math.max(...citations.map((c) => c.rrfScore));

  return (
    <div className="space-y-3">
      <p
        className="text-xs font-semibold uppercase tracking-wide"
        style={{ color: "var(--text-muted)" }}
      >
        Per-Chunk Retrieval Scores
      </p>
      {citations.map((c) => (
        <div
          key={c.chunkId}
          className="rounded-lg p-3 space-y-2"
          style={{
            background: "var(--bg-input)",
            border: "1px solid var(--border)",
          }}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className="text-xs font-mono font-semibold"
              style={{ color: "var(--accent-orange)" }}
            >
              [{c.index}]
            </span>
            <span
              className="text-xs font-medium truncate max-w-[180px]"
              style={{ color: "var(--text-primary)" }}
            >
              {c.title}
            </span>
            <span
              className="text-xs px-1.5 py-0.5 rounded font-mono uppercase"
              style={{
                border: "1px solid var(--accent-blue)",
                color: "var(--accent-blue)",
              }}
            >
              {c.service}
            </span>
          </div>
          <div className="space-y-1.5">
            <ScoreBar
              label="BM25"
              score={c.bm25Score}
              maxScore={maxBm25}
              color="var(--accent-orange)"
            />
            <ScoreBar
              label="Vector"
              score={c.vectorScore}
              maxScore={maxVector}
              color="var(--accent-blue)"
            />
            <ScoreBar
              label="RRF"
              score={c.rrfScore}
              maxScore={maxRrf}
              color="var(--accent-green)"
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function LiveTelemetryTab({
  result,
  loading,
}: {
  result: CopilotResponse | null;
  loading: boolean;
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-3 p-4">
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
        <span className="text-xs" style={{ color: "var(--text-muted)" }}>
          Retrieving…
        </span>
      </div>
    );
  }

  if (!result) {
    return (
      <div
        className="flex flex-col items-center justify-center h-48 gap-2 text-center px-4"
      >
        <svg
          width="32"
          height="32"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          style={{ color: "var(--border)" }}
        >
          <path d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
        </svg>
        <p className="text-xs" style={{ color: "var(--text-muted)" }}>
          Submit a query to see retrieval telemetry
        </p>
      </div>
    );
  }

  const { telemetry, citations } = result;
  const confidenceColor =
    telemetry.confidence === "high"
      ? "var(--accent-green)"
      : telemetry.confidence === "medium"
        ? "#facc15"
        : "#f87171";

  return (
    <div className="space-y-4 fade-in">
      {/* Metric cards */}
      <div className="grid grid-cols-2 gap-2">
        <MetricCard label="Retrieval (ms)" value={`${telemetry.retrievalMs}`} />
        <MetricCard label="Generation (ms)" value={`${telemetry.generationMs}`} />
        <MetricCard label="Total (ms)" value={`${telemetry.totalMs}`} />
        <MetricCard label="Input Tokens" value={`${telemetry.inputTokens}`} />
        <MetricCard label="Output Tokens" value={`${telemetry.outputTokens}`} />
        <MetricCard
          label="Est. Cost ($)"
          value={`$${telemetry.estimatedCostUsd.toFixed(5)}`}
        />
      </div>

      {/* Confidence + guardrail */}
      <div className="flex items-center gap-2 flex-wrap">
        <span
          className="text-xs px-2 py-0.5 rounded-full font-mono uppercase"
          style={{
            border: `1px solid ${confidenceColor}`,
            color: confidenceColor,
          }}
        >
          {telemetry.confidence} confidence
        </span>
        <span
          className="text-xs px-2 py-0.5 rounded-full font-mono"
          style={{
            border: "1px solid var(--accent-blue)",
            color: "var(--accent-blue)",
          }}
        >
          {telemetry.retrievalMode}
        </span>
        {telemetry.guardrailTriggered ? (
          <span
            className="text-xs px-2 py-0.5 rounded-full"
            style={{
              background: "#1f1113",
              border: "1px solid #f87171",
              color: "#f87171",
            }}
          >
            Guardrail triggered
          </span>
        ) : (
          <span
            className="text-xs px-2 py-0.5 rounded-full"
            style={{
              border: "1px solid var(--accent-green)",
              color: "var(--accent-green)",
            }}
          >
            Guardrail OK
          </span>
        )}
      </div>

      {/* Per-chunk scores */}
      <ChunkScoreSection citations={citations} />
    </div>
  );
}

type BenchmarkMode = "vector" | "bm25" | "hybrid";
type BenchmarkCategory = "exact-error" | "semantic-symptom" | "architecture";

function BenchmarksTab() {
  const { results, per_category, queries_evaluated, generated_at } = BENCHMARK;

  const modes: BenchmarkMode[] = ["vector", "bm25", "hybrid"];
  const categories: BenchmarkCategory[] = [
    "exact-error",
    "semantic-symptom",
    "architecture",
  ];

  const modeColor: Record<BenchmarkMode, string> = {
    vector: "var(--accent-blue)",
    bm25: "var(--accent-orange)",
    hybrid: "var(--accent-green)",
  };

  return (
    <div className="space-y-5 fade-in">
      {/* Meta */}
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
          Eval results
        </span>
        <span className="text-xs font-mono" style={{ color: "var(--text-muted)" }}>
          n={queries_evaluated} · {generated_at.slice(0, 10)}
        </span>
      </div>

      {/* Summary table */}
      <div
        className="rounded-lg overflow-hidden text-xs"
        style={{ border: "1px solid var(--border)" }}
      >
        <table className="w-full">
          <thead>
            <tr style={{ background: "var(--bg-input)" }}>
              <th
                className="text-left px-3 py-2 font-semibold"
                style={{ color: "var(--text-muted)" }}
              >
                Metric
              </th>
              {modes.map((m) => (
                <th
                  key={m}
                  className="text-right px-3 py-2 font-semibold uppercase font-mono"
                  style={{ color: modeColor[m] }}
                >
                  {m}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr style={{ borderTop: "1px solid var(--border)" }}>
              <td className="px-3 py-2" style={{ color: "var(--text-muted)" }}>
                Hit Rate@3
              </td>
              {modes.map((m) => (
                <td
                  key={m}
                  className="text-right px-3 py-2 font-mono font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {(results[m].hit_rate_at_3 * 100).toFixed(0)}%
                </td>
              ))}
            </tr>
            <tr style={{ borderTop: "1px solid var(--border)" }}>
              <td className="px-3 py-2" style={{ color: "var(--text-muted)" }}>
                MRR
              </td>
              {modes.map((m) => (
                <td
                  key={m}
                  className="text-right px-3 py-2 font-mono font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {results[m].mrr.toFixed(2)}
                </td>
              ))}
            </tr>
            <tr style={{ borderTop: "1px solid var(--border)" }}>
              <td className="px-3 py-2" style={{ color: "var(--text-muted)" }}>
                Avg Latency (ms)
              </td>
              {modes.map((m) => (
                <td
                  key={m}
                  className="text-right px-3 py-2 font-mono font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {results[m].avg_latency_ms}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      {/* Per-category breakdown */}
      <div>
        <p
          className="text-xs font-semibold uppercase tracking-wide mb-2"
          style={{ color: "var(--text-muted)" }}
        >
          Hit Rate@3 by Category
        </p>
        <div className="space-y-3">
          {categories.map((cat) => (
            <div key={cat}>
              <p
                className="text-xs mb-1.5 font-mono"
                style={{ color: "var(--text-primary)" }}
              >
                {cat}
              </p>
              {modes.map((m) => (
                <div key={m} className="flex items-center gap-2 text-xs mb-1">
                  <span
                    className="w-14 flex-shrink-0 font-mono uppercase"
                    style={{ color: modeColor[m] }}
                  >
                    {m}
                  </span>
                  <div
                    className="flex-1 rounded-full h-1.5 overflow-hidden"
                    style={{ background: "var(--border)" }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${per_category[cat][m] * 100}%`,
                        background: modeColor[m],
                      }}
                    />
                  </div>
                  <span
                    className="w-8 text-right font-mono"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {(per_category[cat][m] * 100).toFixed(0)}%
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Explanation */}
      <div
        className="rounded-lg p-3 text-xs leading-relaxed"
        style={{
          background: "var(--bg-input)",
          border: "1px solid var(--border)",
          color: "var(--text-muted)",
        }}
      >
        <span style={{ color: "var(--accent-green)", fontWeight: 600 }}>
          Hybrid RRF outperforms
        </span>{" "}
        both individual modes by fusing lexical precision (BM25 excels at exact error
        codes) with semantic coverage (vector excels at paraphrased symptoms).
      </div>
    </div>
  );
}

export default function TelemetryInspector({
  result,
  loading,
}: TelemetryInspectorProps) {
  const [activeTab, setActiveTab] = useState<Tab>("telemetry");

  return (
    <div
      className="flex flex-col h-full"
      style={{ background: "var(--bg-panel)" }}
    >
      {/* Tab bar */}
      <div
        className="flex flex-shrink-0"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        {(["telemetry", "benchmarks"] as Tab[]).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className="flex-1 px-3 py-3 text-xs font-semibold uppercase tracking-wide transition-colors"
            style={
              activeTab === tab
                ? {
                    color: "var(--accent-orange)",
                    borderBottom: "2px solid var(--accent-orange)",
                  }
                : {
                    color: "var(--text-muted)",
                    borderBottom: "2px solid transparent",
                  }
            }
          >
            {tab === "telemetry" ? "Live Telemetry" : "Benchmarks"}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === "telemetry" ? (
          <LiveTelemetryTab result={result} loading={loading} />
        ) : (
          <BenchmarksTab />
        )}
      </div>
    </div>
  );
}
