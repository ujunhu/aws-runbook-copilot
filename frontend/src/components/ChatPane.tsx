"use client";

import { useState, useRef, useEffect, useCallback } from "react";

type WidgetType = "none" | "metrics" | "case_study" | "iac";

interface Message {
  role: "user" | "assistant";
  content: string;
}

interface LoadingStage {
  label: string;
  after: number; // ms
}

const LOADING_STAGES: LoadingStage[] = [
  { label: "Searching knowledge base…", after: 0 },
  { label: "Retrieving context from vector store…", after: 2500 },
  { label: "Lambda warming up — almost there…", after: 5500 },
];

const EXAMPLE_QUESTIONS = [
  "What AWS services has Junhu worked with?",
  "Tell me about the GenAI chatbot project.",
  "What IaC tools does Junhu use?",
];

function LoadingBubble() {
  const [stageIdx, setStageIdx] = useState(0);

  useEffect(() => {
    const timers = LOADING_STAGES.slice(1).map((s, i) =>
      setTimeout(() => setStageIdx(i + 1), s.after),
    );
    return () => timers.forEach(clearTimeout);
  }, []);

  return (
    <div className="flex items-start gap-3 fade-in">
      <div
        className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 mt-0.5"
        style={{ background: "var(--accent-orange)", color: "#000" }}
      >
        J
      </div>
      <div
        className="rounded-2xl rounded-tl-sm px-4 py-3 max-w-[85%] text-sm"
        style={{
          background: "var(--bg-message)",
          border: "1px solid var(--border)",
        }}
      >
        <div className="flex items-center gap-2">
          <div className="flex gap-1">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  background: "var(--accent-orange)",
                  animation: `pulse-dot 1.2s ease-in-out ${i * 0.2}s infinite`,
                }}
              />
            ))}
          </div>
          <span className="text-xs" style={{ color: "var(--text-muted)" }}>
            {LOADING_STAGES[stageIdx].label}
          </span>
        </div>
      </div>
    </div>
  );
}

function MessageBubble({ message }: { message: Message }) {
  const isUser = message.role === "user";
  return (
    <div
      className={`flex items-start gap-3 fade-in ${isUser ? "flex-row-reverse" : ""}`}
    >
      <div
        className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 mt-0.5"
        style={
          isUser
            ? {
                background: "var(--bg-input)",
                color: "var(--text-muted)",
                border: "1px solid var(--border)",
              }
            : { background: "var(--accent-orange)", color: "#000" }
        }
      >
        {isUser ? "R" : "J"}
      </div>
      <div
        className="rounded-2xl px-4 py-3 max-w-[85%] text-sm leading-relaxed whitespace-pre-wrap"
        style={
          isUser
            ? {
                background: "var(--bg-input)",
                color: "var(--text-primary)",
                borderRadius: "1rem 0.25rem 1rem 1rem",
                border: "1px solid var(--border)",
              }
            : {
                background: "var(--bg-message)",
                color: "var(--text-primary)",
                borderRadius: "0.25rem 1rem 1rem 1rem",
                border: "1px solid var(--border)",
              }
        }
      >
        {message.content}
      </div>
    </div>
  );
}

export default function ChatPane({
  onWidget,
}: {
  onWidget: (w: WidgetType) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || loading) return;

      setInput("");
      setError(null);
      setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
      setLoading(true);

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: trimmed }),
        });

        const data = await res.json();

        if (!res.ok) {
          const msg = data?.error || data?.message || `Error ${res.status}`;
          if (res.status === 503 && msg.toLowerCase().includes("warm")) {
            setError(
              "Lambda is warming up (cold start). Please retry in a few seconds.",
            );
          } else {
            setError(msg);
          }
          return;
        }

        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: data.response_text },
        ]);
        if (data.widget) onWidget(data.widget as WidgetType);
      } catch {
        setError("Network error — check your connection.");
      } finally {
        setLoading(false);
        setTimeout(() => inputRef.current?.focus(), 50);
      }
    },
    [loading, onWidget],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  const isEmpty = messages.length === 0 && !loading;

  return (
    <div className="flex flex-col h-full">
      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {isEmpty && (
          <div className="flex flex-col items-center justify-center h-full gap-6 fade-in">
            <div className="text-center">
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center text-xl font-bold mx-auto mb-3"
                style={{ background: "var(--accent-orange)", color: "#000" }}
              >
                J
              </div>
              <p
                className="font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                Junhu Woo · AI Portfolio
              </p>
              <p
                className="text-xs mt-1"
                style={{ color: "var(--text-muted)" }}
              >
                Cloud DevOps Intern · AWS · GWU &apos;26
              </p>
            </div>
            <p
              className="text-sm text-center max-w-xs"
              style={{ color: "var(--text-muted)" }}
            >
              Ask me anything about Junhu&apos;s background. The panel on the
              right updates based on the topic.
            </p>
          </div>
        )}

        {messages.map((m, i) => (
          <MessageBubble key={i} message={m} />
        ))}

        {loading && <LoadingBubble />}

        {error && (
          <div
            className="rounded-lg px-4 py-3 text-sm flex items-center justify-between gap-3 fade-in"
            style={{
              background: "#1f1113",
              border: "1px solid #7f1d1d",
              color: "#fca5a5",
            }}
          >
            <span>{error}</span>
            <button
              onClick={() => {
                setError(null);
                sendMessage(messages[messages.length - 1]?.content ?? "");
              }}
              className="text-xs underline flex-shrink-0"
              style={{ color: "#f87171" }}
            >
              Retry
            </button>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Example chips — show only when empty */}
      {isEmpty && (
        <div className="px-4 pb-2 flex flex-wrap gap-2">
          {EXAMPLE_QUESTIONS.map((q) => (
            <button
              key={q}
              onClick={() => sendMessage(q)}
              className="text-xs px-3 py-1.5 rounded-full transition-colors"
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border)",
                color: "var(--text-muted)",
              }}
              onMouseEnter={(e) => {
                (e.target as HTMLElement).style.borderColor =
                  "var(--accent-orange)";
                (e.target as HTMLElement).style.color = "var(--accent-orange)";
              }}
              onMouseLeave={(e) => {
                (e.target as HTMLElement).style.borderColor = "var(--border)";
                (e.target as HTMLElement).style.color = "var(--text-muted)";
              }}
            >
              {q}
            </button>
          ))}
        </div>
      )}

      {/* Input */}
      <div
        className="p-3 flex gap-2 items-end"
        style={{
          borderTop: "1px solid var(--border)",
          background: "var(--bg-panel)",
        }}
      >
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask about Junhu's experience…"
          rows={1}
          disabled={loading}
          className="flex-1 resize-none rounded-xl px-4 py-2.5 text-sm outline-none transition-colors"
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
          onClick={() => sendMessage(input)}
          disabled={loading || !input.trim()}
          className="w-10 h-10 rounded-xl flex items-center justify-center transition-opacity flex-shrink-0"
          style={{
            background: "var(--accent-orange)",
            color: "#000",
            opacity: loading || !input.trim() ? 0.4 : 1,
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
