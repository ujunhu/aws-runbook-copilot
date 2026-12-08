"use client";

import { useEffect, useState, useCallback } from "react";

interface Metrics {
  api_latency_p50_ms: number | null;
  api_latency_p99_ms: number | null;
  lambda_invocations_24h: number;
  lambda_error_rate_pct: number;
  as_of: string;
  window_days: number;
  no_traffic?: boolean;
}

function LatencyBar({
  value,
  max,
  color,
}: {
  value: number | null;
  max: number;
  color: string;
}) {
  const pct = value != null ? Math.min((value / max) * 100, 100) : 0;
  return (
    <div className="flex items-center gap-3">
      <div
        className="flex-1 h-1.5 rounded-full"
        style={{ background: "var(--border)" }}
      >
        <div
          className="h-full rounded-full transition-all duration-700"
          style={{ width: `${pct}%`, background: color }}
        />
      </div>
    </div>
  );
}

function formatMs(v: number | null) {
  if (v == null) return "—";
  return `${v} ms`;
}

function formatTs(iso: string) {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export default function MetricsPanel() {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fetch_ = useCallback(async () => {
    try {
      const res = await fetch("/api/metrics");
      if (!res.ok) throw new Error(`${res.status}`);
      setMetrics(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "fetch failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetch_();
    const id = setInterval(() => { void fetch_(); }, 60_000);
    return () => clearInterval(id);
  }, [fetch_]);

  const maxLatency = Math.max(metrics?.api_latency_p99_ms ?? 500, 500);

  return (
    <div className="flex flex-col gap-4 font-mono text-sm">
      {/* Header */}
      <div className="flex items-center justify-between">
        <span
          className="text-xs uppercase tracking-widest"
          style={{ color: "var(--accent-green)" }}
        >
          CloudWatch · Live
        </span>
        {metrics && (
          <span className="text-xs" style={{ color: "var(--text-muted)" }}>
            as of {formatTs(metrics.as_of)}
          </span>
        )}
      </div>

      {loading && (
        <p className="text-xs" style={{ color: "var(--text-muted)" }}>
          Fetching metrics…
        </p>
      )}

      {error && (
        <p className="text-xs" style={{ color: "#f87171" }}>
          {error === "503"
            ? "Metrics unavailable — retry in 30s"
            : `Error: ${error}`}
        </p>
      )}

      {metrics && !metrics.no_traffic && (
        <div className="flex flex-col gap-4">
          {/* Latency */}
          <div
            className="rounded-lg p-3 flex flex-col gap-3"
            style={{
              background: "var(--bg-message)",
              border: "1px solid var(--border)",
            }}
          >
            <p
              className="text-xs uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              API Latency · {metrics.window_days}d window
            </p>
            <div className="flex flex-col gap-2">
              <div className="flex justify-between items-center">
                <span style={{ color: "var(--accent-green)" }}>p50</span>
                <span style={{ color: "var(--text-primary)" }}>
                  {formatMs(metrics.api_latency_p50_ms)}
                </span>
              </div>
              <LatencyBar
                value={metrics.api_latency_p50_ms}
                max={maxLatency}
                color="var(--accent-green)"
              />
              <div className="flex justify-between items-center mt-1">
                <span style={{ color: "var(--accent-orange)" }}>p99</span>
                <span style={{ color: "var(--text-primary)" }}>
                  {formatMs(metrics.api_latency_p99_ms)}
                </span>
              </div>
              <LatencyBar
                value={metrics.api_latency_p99_ms}
                max={maxLatency}
                color="var(--accent-orange)"
              />
            </div>
          </div>

          {/* Invocations */}
          <div
            className="rounded-lg p-3 flex flex-col gap-2"
            style={{
              background: "var(--bg-message)",
              border: "1px solid var(--border)",
            }}
          >
            <p
              className="text-xs uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              Invocations
            </p>
            <div className="flex justify-between">
              <span style={{ color: "var(--text-muted)" }}>Last 24h</span>
              <span style={{ color: "var(--accent-blue)" }}>
                {metrics.lambda_invocations_24h}
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: "var(--text-muted)" }}>Error rate</span>
              <span
                style={{
                  color:
                    metrics.lambda_error_rate_pct > 0
                      ? "#f87171"
                      : "var(--accent-green)",
                }}
              >
                {metrics.lambda_error_rate_pct.toFixed(1)}%
              </span>
            </div>
          </div>
        </div>
      )}

      {metrics?.no_traffic && (
        <div
          className="rounded-lg p-3"
          style={{
            background: "var(--bg-message)",
            border: "1px solid var(--border)",
          }}
        >
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            No traffic yet — metrics populate after the first API requests.
          </p>
        </div>
      )}

      {/* Stack info */}
      <div
        className="rounded-lg p-3 flex flex-col gap-1.5"
        style={{
          background: "var(--bg-message)",
          border: "1px solid var(--border)",
        }}
      >
        <p
          className="text-xs uppercase tracking-wider mb-1"
          style={{ color: "var(--text-muted)" }}
        >
          Stack
        </p>
        {[
          ["Runtime", "Python 3.12 · Lambda"],
          ["Vector DB", "S3 + numpy cosine sim"],
          ["LLM", "Bedrock · Claude Haiku 4.5"],
          ["Region", "us-east-1"],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between text-xs">
            <span style={{ color: "var(--text-muted)" }}>{k}</span>
            <span style={{ color: "var(--text-primary)" }}>{v}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
