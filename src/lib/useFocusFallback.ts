import { useEffect, type RefObject } from "react";

// Where focus goes when the focused element can't keep it, by the
// data-focus-region it was in: the first of these data-focus-target elements
// that is there and can take it. The scan card comes last: it only holds focus
// while its buttons are off. For people it is never the name box, which would
// bring up a phone's keyboard.
const TARGETS: Record<string, string[]> = {
  people: ["people"],
  receipt: ["take-photo", "receipt", "scan-card"],
  scan: ["take-photo", "receipt", "scan-card"],
  viewer: ["view-receipt", "receipt", "scan-card"],
};

/**
 * Keeps keyboard focus on the screen when the part of `rootRef` it is in folds
 * or closes, or when the photo buttons go off, instead of dropping it back to the
 * top of the page. Leaves focus alone if it has moved anywhere else in the
 * meantime.
 */
export function useFocusFallback(rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let last: { element: HTMLElement; region: string } | null = null;

    function handleFocusIn(e: FocusEvent) {
      const element = e.target as HTMLElement;
      const region = root!.contains(element)
        ? element.closest<HTMLElement>("[data-focus-region]")?.dataset
            .focusRegion
        : undefined;
      last = region ? { element, region } : null;
    }

    // Left for nothing (a tap on the page), as opposed to having disappeared:
    // some browsers send this event for that too, before removing the element
    function handleFocusOut(e: FocusEvent) {
      queueMicrotask(() => {
        if (
          last?.element === e.target &&
          last.element.isConnected &&
          !last.element.matches(":disabled") &&
          document.activeElement === document.body
        ) {
          last = null;
        }
      });
    }

    const observer = new MutationObserver(() => {
      if (!last) return;
      const { element: lastElement, region } = last;
      const canKeepFocus =
        lastElement.isConnected &&
        !(
          (region === "scan" || region === "receipt") &&
          lastElement.matches(":disabled")
        ) &&
        lastElement.dataset.focusTarget !== "scan-card";
      if (canKeepFocus) return;
      // A button that just went off can still count as focused
      const active = document.activeElement;
      if (active !== document.body && active !== lastElement) return;
      for (const target of TARGETS[region]) {
        const element = root.querySelector<HTMLElement>(
          `[data-focus-target="${target}"]:not(:disabled)`,
        );
        if (element) {
          // Items can arrive at any time: never scroll the page for this
          element.focus({ preventScroll: true });
          return;
        }
      }
    });

    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("focusout", handleFocusOut);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributeFilter: ["disabled"],
    });
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("focusout", handleFocusOut);
      observer.disconnect();
    };
  }, [rootRef]);
}
