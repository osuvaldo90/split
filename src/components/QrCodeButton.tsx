import { useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { encode } from "uqr";

interface QrCodeButtonProps {
  /** The bill's 6-character code */
  code: string;
}

/**
 * Header button that opens the bill's QR code in a panel over the page.
 *
 * The panel is a native modal <dialog>: Escape closes it, the page behind it
 * is inert, and neither the URL nor the open tab changes. index.css stops the
 * page from scrolling while it is open.
 */
export default function QrCodeButton({ code }: QrCodeButtonProps) {
  const titleId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const pressStartedOutsideRef = useRef(false);

  // Phone cameras only open full addresses, so this includes https://
  const billUrl = `${window.location.origin}/bill/${code}`;

  function handleOpen() {
    // On close the dialog returns focus to whatever had it before opening.
    // Safari doesn't focus a button when it's tapped, so do it here.
    buttonRef.current?.focus({ preventScroll: true });
    // Render the content first, so the close button exists to be focused
    flushSync(() => setIsOpen(true));
    dialogRef.current?.showModal();
    closeButtonRef.current?.focus();
  }

  function handleClose() {
    dialogRef.current?.close();
  }

  // The content fills the dialog, so only the backdrop targets the dialog itself
  function handleDialogClick(e: React.MouseEvent) {
    // Ignore drags that start inside, such as selecting the bill code
    if (e.target === e.currentTarget && pressStartedOutsideRef.current) {
      handleClose();
    }
  }

  // The close button is the only control. Without this, Tab would leave the
  // page for the browser's own controls.
  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Tab") {
      e.preventDefault();
      closeButtonRef.current?.focus();
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={handleOpen}
        className="w-[72px] shrink-0 self-stretch flex flex-col items-center justify-center text-blue-600 hover:text-blue-800 active:bg-blue-100 transition-colors"
        aria-label="Show QR code"
        aria-haspopup="dialog"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-7 w-7"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z" />
          <path d="M14 13v4M13 20h4M17 14h4M20 17v4" />
        </svg>
        <span className="text-xs font-medium mt-1">QR code</span>
      </button>

      {/* Colors are explicit because browsers give <dialog> dark ones in dark
          mode, and cameras need black on white */}
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onClose={(e) => {
          // Fires a moment after closing, when it may already be open again
          if (!e.currentTarget.open) setIsOpen(false);
        }}
        onMouseDown={(e) => {
          pressStartedOutsideRef.current = e.target === e.currentTarget;
        }}
        onClick={handleDialogClick}
        onKeyDown={handleKeyDown}
        className="m-auto w-[calc(100vw-2rem)] max-w-md rounded-2xl bg-white p-0 text-gray-900 shadow-xl scheme-only-light backdrop:bg-black/70"
      >
        {/* The inner div is focusable so a tap in it keeps keyboard focus in
            the panel */}
        {isOpen && (
          <div tabIndex={-1} className="outline-none">
            <div className="flex items-center justify-between pt-2 pl-5 pr-2">
              <h2 id={titleId} className="text-lg font-semibold">
                Scan to join
              </h2>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={handleClose}
                className="flex h-11 w-11 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 active:bg-gray-200 transition-colors"
                aria-label="Close"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-6 w-6"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              </button>
            </div>

            <QrCode value={billUrl} label={`QR code to join bill ${code}`} />

            <div className="px-4 pb-4 text-center">
              <p className="text-sm text-gray-600">
                Can&apos;t scan? Enter this code in Split:
              </p>
              <p className="mt-1 text-2xl font-mono font-bold tracking-widest">
                {code}
              </p>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}

/** Draws `value` as a black-on-white QR code, in the browser. */
function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    // border: the 4-module white margin scanners need
    const { size, data } = encode(value, { ecc: "M", border: 4 });
    const path = data
      .flatMap((row, y) =>
        row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : "")),
      )
      .join("");
    return { size, path };
  }, [value]);

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      // Shrinks to keep the whole panel on screen when a phone is sideways
      className="block w-full max-h-[calc(100dvh-11rem)]"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
