import React from "react";

const STACK_PILLS = [
  "Next.js",
  "TypeScript",
  "Python",
  "AWS Bedrock",
  "EKS/K8s",
  "Terraform",
];

export default function EngineerHeader() {
  return (
    <header
      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 flex-shrink-0"
      style={{
        background: "var(--bg-panel)",
        borderBottom: "1px solid var(--border)",
      }}
    >
      {/* Left: identity + credentials */}
      <div className="flex items-center gap-3 flex-wrap">
        {/* Initials badge */}
        <div
          className="w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0"
          style={{ background: "var(--accent-orange)", color: "#000" }}
        >
          JW
        </div>

        {/* Name + title + credential badges */}
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className="text-sm font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              Junhu Woo
            </span>
            <span
              className="text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              Full-Stack AI &amp; Cloud Engineer
            </span>
          </div>
          {/* Credential pills */}
          <div className="flex flex-wrap gap-1.5">
            <span
              className="text-xs px-2 py-0.5 rounded-full"
              style={{
                border: "1px solid var(--accent-blue)",
                color: "var(--accent-blue)",
              }}
            >
              AWS Cloud Support Intern
            </span>
            <span
              className="text-xs px-2 py-0.5 rounded-full"
              style={{
                border: "1px solid var(--accent-green)",
                color: "var(--accent-green)",
              }}
            >
              EMR on EKS Workshop Lead
            </span>
            <span
              className="text-xs px-2 py-0.5 rounded-full"
              style={{
                border: "1px solid var(--border)",
                color: "var(--text-muted)",
              }}
            >
              GWU B.A. Applied Science &amp; Tech
            </span>
          </div>
        </div>
      </div>

      {/* Right: stack pills + links + live indicator */}
      <div className="flex items-center gap-3 flex-wrap">
        {/* Stack pills */}
        <div className="flex flex-wrap gap-1.5">
          {STACK_PILLS.map((pill) => (
            <span
              key={pill}
              className="text-xs px-2 py-0.5 rounded font-mono"
              style={{
                background: "var(--bg-message)",
                border: "1px solid var(--border)",
                color: "var(--text-muted)",
              }}
            >
              {pill}
            </span>
          ))}
        </div>

        {/* Links */}
        <div className="flex items-center gap-2">
          <a
            href="https://github.com/ujunhu"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-opacity hover:opacity-70"
            style={{ color: "var(--text-muted)" }}
            aria-label="GitHub"
          >
            {/* GitHub icon */}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
            </svg>
          </a>
          <a
            href="https://linkedin.com/in/junhuwoo"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-opacity hover:opacity-70"
            style={{ color: "var(--text-muted)" }}
            aria-label="LinkedIn"
          >
            {/* LinkedIn icon */}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
            </svg>
          </a>
        </div>

        {/* Live indicator */}
        <span
          className="flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-mono"
          style={{
            background: "var(--bg-message)",
            border: "1px solid var(--border)",
            color: "var(--accent-green)",
          }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full flex-shrink-0"
            style={{
              background: "var(--accent-green)",
              animation: "pulse-dot 2s ease-in-out infinite",
            }}
          />
          live · us-east-1
        </span>
      </div>
    </header>
  );
}
