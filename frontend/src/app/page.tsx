"use client";

import { useState } from "react";
import ChatPane from "@/components/ChatPane";
import WidgetPanel from "@/components/WidgetPanel";

type WidgetType = "none" | "metrics" | "case_study" | "iac";

export default function Home() {
  const [widget, setWidget] = useState<WidgetType>("none");

  return (
    <div
      className="flex flex-col h-full"
      style={{ background: "var(--bg-page)" }}
    >
      {/* Header */}
      <header
        className="flex items-center justify-between px-5 py-3 flex-shrink-0"
        style={{
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
        }}
      >
        <div className="flex items-center gap-3">
          <div
            className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold"
            style={{ background: "var(--accent-orange)", color: "#000" }}
          >
            J
          </div>
          <div>
            <span
              className="text-sm font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              Junhu Woo
            </span>
            <span
              className="text-xs ml-2"
              style={{ color: "var(--text-muted)" }}
            >
              Cloud Portfolio
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className="flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-mono"
            style={{
              background: "var(--bg-message)",
              border: "1px solid var(--border)",
              color: "var(--accent-green)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                background: "var(--accent-green)",
                animation: "pulse-dot 2s ease-in-out infinite",
              }}
            />
            live · us-east-1
          </span>
        </div>
      </header>

      {/* Body: chat + widget */}
      <div className="flex flex-1 overflow-hidden">
        {/* Chat — 60% */}
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
          <ChatPane onWidget={setWidget} />
        </div>

        {/* Widget panel — 40%, hidden on small screens */}
        <div className="hidden md:flex flex-col w-[380px] xl:w-[420px] flex-shrink-0 overflow-hidden">
          <WidgetPanel widget={widget} />
        </div>
      </div>
    </div>
  );
}
