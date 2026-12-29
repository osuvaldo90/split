import { useEffect, useState, type RefObject } from "react";

/**
 * Whether a text box has focus, for deciding what to show around it. When a tap
 * or click takes the focus away, this says so only once that tap is over:
 * something that folds in the middle of it would make it miss, or land on
 * something else. Switching to another app doesn't count as leaving the box.
 */
export function useBoxFocus(boxRef: RefObject<HTMLElement | null>) {
  const [hasFocus, setHasFocus] = useState(false);

  useEffect(() => {
    // A tap on a phone also sends the mouse events, all of them at its end. It
    // moves the focus at mousedown.
    let isPressed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // After the click, which comes right after mouseup, and after focus has
    // arrived wherever it is going
    function checkSoon() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (isPressed) return;
        setHasFocus(
          boxRef.current !== null && document.activeElement === boxRef.current,
        );
      });
    }

    function handleFocusIn(e: FocusEvent) {
      if (e.target === boxRef.current) setHasFocus(true);
    }
    function handleFocusOut(e: FocusEvent) {
      if (e.target === boxRef.current) checkSoon();
    }
    function handlePress() {
      isPressed = true;
    }
    function handleRelease() {
      if (!isPressed) return;
      isPressed = false;
      checkSoon();
    }
    // Some presses end without a mouseup, for example in a context menu
    function handleMove(e: MouseEvent) {
      if (e.buttons === 0) handleRelease();
    }

    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("focusout", handleFocusOut);
    window.addEventListener("mousedown", handlePress, true);
    window.addEventListener("mouseup", handleRelease, true);
    window.addEventListener("dragend", handleRelease, true);
    window.addEventListener("mousemove", handleMove, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("focusout", handleFocusOut);
      window.removeEventListener("mousedown", handlePress, true);
      window.removeEventListener("mouseup", handleRelease, true);
      window.removeEventListener("dragend", handleRelease, true);
      window.removeEventListener("mousemove", handleMove, true);
    };
  }, [boxRef]);

  return hasFocus;
}
