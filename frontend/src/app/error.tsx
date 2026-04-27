"use client";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div
      className="flex flex-col items-center justify-center h-full gap-4 text-sm"
      style={{ background: "var(--bg-page)", color: "var(--text-muted)" }}
    >
      <p style={{ color: "#f87171" }}>Something went wrong.</p>
      <p className="text-xs">{error.message}</p>
      <button
        onClick={reset}
        className="text-xs px-3 py-1.5 rounded-lg"
        style={{
          background: "var(--bg-input)",
          border: "1px solid var(--border)",
          color: "var(--text-primary)",
        }}
      >
        Try again
      </button>
    </div>
  );
}
