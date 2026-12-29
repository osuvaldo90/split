import { useEffect, useState, type ReactNode } from "react";

interface BillToastProps {
  // Shown until 3 seconds after this last changed
  updates: number;
  // Has to stay the same function between renders, or it starts over
  onDismiss: (updates: number) => void;
  children: ReactNode;
}

/**
 * The pop-up at the top of a bill, on any tab: "Jules joined", or "Dana claimed
 * Caesar salad for you".
 */
export default function BillToast({
  updates,
  onDismiss,
  children,
}: BillToastProps) {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    // Trigger animation on mount
    const frame = requestAnimationFrame(() => setIsVisible(true));
    // Fade out after 3 seconds, and go once that's done
    const hide = setTimeout(() => setIsVisible(false), 3000);
    const dismiss = setTimeout(() => onDismiss(updates), 3300);

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(hide);
      clearTimeout(dismiss);
    };
  }, [updates, onDismiss]);

  return (
    <div
      data-testid="bill-toast"
      className={`fixed top-14 left-1/2 w-max -translate-x-1/2 z-50 transition-all duration-300 ${
        isVisible ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-2"
      }`}
    >
      <div className="flex gap-1 max-w-[calc(100vw-2rem)] bg-gray-100 text-gray-700 px-4 py-2 rounded-full text-sm shadow-sm whitespace-nowrap">
        {children}
      </div>
    </div>
  );
}

export function JoinedMessage({ name }: { name: string }) {
  return (
    <>
      <span className="font-medium truncate" title={name}>
        {name}
      </span>{" "}
      <span className="shrink-0">joined</span>
    </>
  );
}

export function ClaimedMessage({
  maker,
  itemNames,
}: {
  maker: string;
  itemNames: string[];
}) {
  if (itemNames.length > 1) {
    return (
      <>
        <span className="font-medium truncate" title={maker}>
          {maker}
        </span>{" "}
        <span className="shrink-0">
          claimed {itemNames.length} items for you
        </span>
      </>
    );
  }
  const [itemName] = itemNames;
  return (
    <>
      {/* Some of both names shows, however long they are */}
      <span
        className="shrink-0 max-w-[24vw] font-medium truncate"
        title={maker}
      >
        {maker}
      </span>{" "}
      <span className="shrink-0">claimed</span>{" "}
      <span className="truncate" title={itemName}>
        {itemName}
      </span>{" "}
      <span className="shrink-0">for you</span>
    </>
  );
}
