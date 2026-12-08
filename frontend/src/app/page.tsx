"use client";

import { useState } from "react";
import EngineerHeader from "@/components/EngineerHeader";
import CopilotPane from "@/components/CopilotPane";
import TelemetryInspector from "@/components/TelemetryInspector";
import type { CopilotResponse } from "@/lib/types/copilot";

export default function Home() {
  const [result, setResult] = useState<CopilotResponse | null>(null);
  const [loading, setLoading] = useState(false);

  return (
    <div
      className="flex flex-col h-full"
      style={{ background: "var(--bg-page)" }}
    >
      <EngineerHeader />

      <div className="flex flex-1 overflow-hidden">
        {/* Left pane — Copilot (~60%) */}
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
          <CopilotPane onResult={setResult} onLoading={setLoading} />
        </div>

        {/* Right pane — Telemetry Inspector (~40%), hidden on mobile */}
        <div
          className="hidden lg:flex flex-col w-96 flex-shrink-0 overflow-hidden"
          style={{ borderLeft: "1px solid var(--border)" }}
        >
          <TelemetryInspector result={result} loading={loading} />
        </div>
      </div>
    </div>
  );
}
