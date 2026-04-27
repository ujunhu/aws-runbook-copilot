"use client";

export default function CaseStudyPanel() {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-center gap-2">
        <span
          className="text-xs uppercase tracking-widest"
          style={{ color: "var(--accent-blue)" }}
        >
          Marketing · Case Study
        </span>
      </div>

      <div
        className="rounded-lg p-4 flex flex-col gap-3"
        style={{
          background: "var(--bg-message)",
          border: "1px solid var(--border)",
        }}
      >
        <p className="font-semibold" style={{ color: "var(--accent-orange)" }}>
          Arkibuna
        </p>
        <p
          className="text-xs leading-relaxed"
          style={{ color: "var(--text-muted)" }}
        >
          Brand identity and go-to-market strategy project applying data-driven
          marketing principles to build a cohesive audience growth strategy.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {[
          { label: "Discipline", value: "Brand Strategy" },
          { label: "Channel", value: "Digital + Social" },
          { label: "Approach", value: "Data-Driven" },
          { label: "Outcome", value: "Growth Roadmap" },
        ].map(({ label, value }) => (
          <div
            key={label}
            className="rounded-lg p-3 flex flex-col gap-1"
            style={{
              background: "var(--bg-message)",
              border: "1px solid var(--border)",
            }}
          >
            <p
              className="text-xs uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              {label}
            </p>
            <p
              className="text-xs font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              {value}
            </p>
          </div>
        ))}
      </div>

      <div
        className="rounded-lg p-3 text-xs"
        style={{
          background: "var(--bg-message)",
          border: "1px solid var(--border)",
        }}
      >
        <p
          className="uppercase tracking-wider mb-2"
          style={{ color: "var(--text-muted)" }}
        >
          Relevant Coursework
        </p>
        <div className="flex flex-wrap gap-1.5">
          {[
            "AI Applications in Marketing",
            "Marketing Research & Strategy",
            "Consumer Behavior",
          ].map((c) => (
            <span
              key={c}
              className="px-2 py-0.5 rounded text-xs"
              style={{
                background: "var(--bg-input)",
                color: "var(--accent-blue)",
                border: "1px solid var(--border)",
              }}
            >
              {c}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
