import { useEffect, type RefObject } from "react";

// Where focus goes when the focused element disappears, by the
// data-focus-region it was in: the first of these data-focus-target elements
// that is there and can take it.
const TARGETS: Record<string, string[]> = {
  people: ["add-person", "people"],
  receipt: ["take-photo", "receipt"],
  viewer: ["view-receipt", "receipt"],
};

/**
 * Keeps keyboard focus on the screen when the part of `rootRef` it is in folds
 * or closes, instead of dropping it back to the top of the page. Leaves focus
 * alone if it has moved anywhere else in the meantime.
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
      if (!last || last.element.isConnected) return;
      if (document.activeElement !== document.body) return;
      for (const target of TARGETS[last.region]) {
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
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("focusout", handleFocusOut);
      observer.disconnect();
    };
  }, [rootRef]);
}
