import type { ReactNode } from "react";
import { useConvexConnectionState } from "convex/react";

/** What to say while there is no connection, or null while there is one. */
function useConnectionMessage(): string | null {
  const { isWebSocketConnected, hasEverConnected } = useConvexConnectionState();
  if (isWebSocketConnected) return null;
  // It never stops trying, so this never says that the connection is lost
  return hasEverConnected ? "Reconnecting..." : "Connecting...";
}

function Spinner({ className }: { className: string }) {
  return (
    <svg
      className={`${className} animate-spin`}
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
      />
    </svg>
  );
}

/**
 * A line under the bill code that says "Reconnecting..." while there is no
 * connection. It takes the place of the usual text (children), which keeps its
 * room, so a short dropout doesn't cover the code or move the page under
 * someone's finger.
 */
export function ConnectionLine({ children }: { children: ReactNode }) {
  const message = useConnectionMessage();
  if (!message) return children;
  return (
    <span className="relative block">
      <span className="invisible">{children}</span>
      <span className="absolute inset-0 flex items-center justify-center gap-1.5 whitespace-nowrap font-medium text-amber-800">
        <Spinner className="w-3 h-3" />
        {message}
      </span>
    </span>
  );
}

/** The same message as a strip, for pages without a bill header. */
export function ConnectionStrip({ className = "" }: { className?: string }) {
  const message = useConnectionMessage();
  if (!message) return null;
  return (
    <div
      className={`flex items-center justify-center gap-2 py-1.5 text-sm font-medium bg-amber-100 text-amber-800 ${className}`}
    >
      <Spinner className="w-4 h-4" />
      {message}
    </div>
  );
}
