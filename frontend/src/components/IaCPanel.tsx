"use client";

const STACK = `recruiter-assistant (us-east-1)
├── API Gateway (prod)
│   ├── POST /api/chat
│   └── GET  /api/metrics
├── Lambda: recruiter-assistant-chat
│   ├── Runtime: Python 3.12
│   ├── Memory:  512 MB
│   └── Bedrock: Claude 3.5 Haiku
├── Lambda: recruiter-assistant-metrics
│   ├── Runtime: Python 3.12
│   └── CloudWatch: GetMetricData
└── S3: recruiter-assistant-lancedb-<account-id>
    └── index.npz (vector store)

Terraform: IAM role + CloudWatch log groups
SAM:       Lambda + API Gateway`;

export default function IaCPanel() {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <span
        className="text-xs uppercase tracking-widest"
        style={{ color: "var(--accent-orange)" }}
      >
        Infrastructure as Code
      </span>

      <div
        className="rounded-lg p-4 font-mono text-xs leading-relaxed overflow-x-auto"
        style={{
          background: "var(--bg-message)",
          border: "1px solid var(--border)",
          color: "var(--accent-green)",
        }}
      >
        <pre className="whitespace-pre">{STACK}</pre>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {[
          { label: "IaC Tools", value: "Terraform + AWS SAM" },
          { label: "Compute", value: "Lambda (serverless)" },
          { label: "Vector Store", value: "S3 + numpy (.npz)" },
          { label: "Auth", value: "X-Api-Key header" },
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
              className="text-xs font-medium font-mono"
              style={{ color: "var(--text-primary)" }}
            >
              {value}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
