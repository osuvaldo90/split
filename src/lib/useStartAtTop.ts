import { useLayoutEffect } from "react";

/**
 * Shows a bill's tab from its top when it opens. The tabs share one page, so
 * otherwise the scroll position of one carries over to the next.
 */
export function useStartAtTop() {
  useLayoutEffect(() => {
    // In braces: newer browsers return a promise from scrollTo, which React
    // would take for a cleanup function
    window.scrollTo(0, 0);
  }, []);
}
