const BUTTON =
  "shrink-0 min-h-[44px] px-2 min-[360px]:px-3 py-2 text-sm font-semibold rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

interface ClaimBarProps {
  // Who the host is claiming for, or null when they aren't
  name: string | null;
  onChange: () => void;
  onDone: () => void;
}

/**
 * Says who the host's taps on items are for. Pinned below the sticky header
 * while the item list scrolls.
 */
export default function ClaimBar({ name, onChange, onDone }: ClaimBarProps) {
  return (
    // Always here, so that screen readers notice when the bar or its name
    // changes
    <div
      role="status"
      className={
        name === null
          ? undefined
          : "sticky top-[var(--session-header-height,84px)] z-[5] -mx-4 px-4 pt-1 pb-2 bg-white"
      }
    >
      {name !== null && (
        <div
          data-testid="claim-for-banner"
          data-focus-region="people"
          className="flex items-center gap-1.5 min-[360px]:gap-2 p-2 min-[360px]:pl-3 bg-blue-500 text-white rounded-lg shadow-md"
        >
          <p className="flex-1 min-w-0 text-sm">
            <span className="block truncate font-semibold" title={name}>
              Claiming for {name}
            </span>{" "}
            <span className="block text-xs min-[360px]:text-sm">
              Tap to claim or unclaim.
            </span>
          </p>
          <button
            type="button"
            onClick={onChange}
            className={`${BUTTON} border border-white hover:bg-blue-600 active:bg-blue-700`}
          >
            Change
          </button>
          <button
            type="button"
            onClick={onDone}
            className={`${BUTTON} text-blue-600 bg-white hover:bg-blue-50 active:bg-blue-100`}
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
}
