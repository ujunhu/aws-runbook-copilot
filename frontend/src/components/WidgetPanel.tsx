"use client";

import MetricsPanel from "./MetricsPanel";
import CaseStudyPanel from "./CaseStudyPanel";
import IaCPanel from "./IaCPanel";

type WidgetType = "none" | "metrics" | "case_study" | "iac";

const LABELS: Record<WidgetType, string> = {
  none: "Overview",
  metrics: "CloudWatch",
  case_study: "Case Study",
  iac: "Infrastructure",
};

function DefaultPanel() {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <span
        className="text-xs uppercase tracking-widest"
        style={{ color: "var(--text-muted)" }}
      >
        Portfolio Overview
      </span>
      <div
        className="rounded-lg p-4 flex flex-col gap-3"
        style={{
          background: "var(--bg-message)",
          border: "1px solid var(--border)",
        }}
      >
        <p
          className="text-xs leading-relaxed"
          style={{ color: "var(--text-muted)" }}
        >
          Ask me about Junhu&apos;s cloud experience, marketing projects, or
          infrastructure work. The panel on the right updates dynamically based
          on the topic.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        {[
          { icon: "☁️", label: "Cloud / AWS", hint: "→ CloudWatch panel" },
          {
            icon: "📊",
            label: "Marketing / Arkibuna",
            hint: "→ Case study panel",
          },
          {
            icon: "⚙️",
            label: "Terraform / IaC",
            hint: "→ Architecture panel",
          },
        ].map(({ icon, label, hint }) => (
          <div
            key={label}
            className="flex items-center justify-between rounded-lg px-3 py-2 text-xs"
            style={{
              background: "var(--bg-message)",
              border: "1px solid var(--border)",
            }}
          >
            <span style={{ color: "var(--text-primary)" }}>
              {icon} {label}
            </span>
            <span style={{ color: "var(--text-muted)" }}>{hint}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function WidgetPanel({ widget }: { widget: WidgetType }) {
  return (
    <div
      className="flex flex-col h-full overflow-y-auto p-4"
      style={{
        background: "var(--bg-panel)",
        borderLeft: "1px solid var(--border)",
      }}
    >
      <div className="mb-4 flex items-center gap-2">
        <div
          className="w-1.5 h-1.5 rounded-full"
          style={{ background: "var(--accent-orange)" }}
        />
        <span
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-primary)" }}
        >
          {LABELS[widget]}
        </span>
      </div>

      <div className="fade-in" key={widget}>
        {widget === "metrics" && <MetricsPanel />}
        {widget === "case_study" && <CaseStudyPanel />}
        {widget === "iac" && <IaCPanel />}
        {widget === "none" && <DefaultPanel />}
      </div>
    </div>
  );
}
