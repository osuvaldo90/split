import { useState, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useQuery } from "../lib/convex";
import { api } from "../../convex/_generated/api";
import { FOCUS_RING, TEXT_BUTTON, textBoxClasses } from "../lib/styles";

const CODE_LENGTH = 6;

interface BillCodeFormProps {
  /** Go to Bill was pressed and there is a bill with this code */
  onFound: (code: string) => void;
  /** Back to starting a new bill */
  onClose: () => void;
}

/**
 * The home page's code step. It only opens a bill that exists: joining happens
 * on the bill's own page (JoinGate.tsx), and it never creates one.
 */
export default function BillCodeForm({ onFound, onClose }: BillCodeFormProps) {
  const [code, setCode] = useState("");
  // Go to Bill was pressed before the code was complete
  const [pressedTooEarly, setPressedTooEarly] = useState(false);
  // Go to Bill was pressed during the check, so act on its answer
  const [isWaiting, setIsWaiting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // A second tap before the page changes would add a second history entry
  const hasOpenedRef = useRef(false);

  const isComplete = code.length === CODE_LENGTH;
  // undefined while checking, null when there is no such bill
  const session = useQuery(
    api.sessions.getByCode,
    isComplete ? { code } : "skip",
  );
  const foundCode = session?.code;
  const notFound = isComplete && session === null;
  const isInvalid = pressedTooEarly || notFound;

  function openBill(foundCode: string) {
    if (hasOpenedRef.current) return;
    hasOpenedRef.current = true;
    onFound(foundCode);
  }

  function handleGo() {
    if (!isComplete) {
      // Render the message first, so the box is read out with it. Focusing
      // within the tap also lets iPhones open the keyboard.
      flushSync(() => setPressedTooEarly(true));
      inputRef.current?.focus();
    } else if (foundCode) {
      openBill(foundCode);
    } else if (notFound) {
      inputRef.current?.focus();
    } else {
      setIsWaiting(true);
    }
  }

  useEffect(() => {
    if (!isWaiting || (!foundCode && !notFound)) return;
    // One answer per press: a bill that appears later doesn't open by itself
    setIsWaiting(false);
    if (foundCode) {
      openBill(foundCode);
    } else {
      inputRef.current?.focus();
    }
  }, [isWaiting, foundCode, notFound]);

  let status: string | null = null;
  if (pressedTooEarly) {
    status = "Enter all 6 characters of the code.";
  } else if (notFound) {
    status = "No bill with this code. Check it with the host.";
  } else if (session) {
    status = `Bill found, hosted by ${session.hostName}.`;
  } else if (isComplete) {
    status = "Checking...";
  }
  const statusColor = isInvalid
    ? "text-red-600"
    : session
      ? "text-green-600"
      : "text-gray-500";

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label
          htmlFor="code"
          className="block text-sm font-medium text-gray-700 text-left"
        >
          Bill code
        </label>
        <input
          ref={inputRef}
          id="code"
          type="text"
          value={code}
          onChange={(e) => {
            setCode(e.target.value.toUpperCase().slice(0, CODE_LENGTH));
            setPressedTooEarly(false);
            setIsWaiting(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleGo();
          }}
          placeholder="ABC123"
          maxLength={CODE_LENGTH}
          autoComplete="off"
          autoFocus
          aria-invalid={isInvalid}
          aria-describedby="code-message"
          className={`${textBoxClasses(isInvalid)} font-mono tracking-widest text-center uppercase`}
        />
        <div id="code-message" className="text-sm text-left break-words">
          {/* Always on the page, so a new status is announced. The hint stays
              outside it, so typing announces nothing. */}
          <p role="status" className={statusColor}>
            {status}
          </p>
          {!status && (
            <p className="text-gray-500">
              It's at the top of the host's screen.
            </p>
          )}
        </div>
      </div>

      <div>
        <button
          type="button"
          onClick={handleGo}
          className={`w-full py-4 text-lg font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 active:bg-blue-800 transition-colors ${FOCUS_RING}`}
        >
          Go to Bill
        </button>
        <button type="button" onClick={onClose} className={TEXT_BUTTON}>
          Start a new bill instead
        </button>
      </div>
    </div>
  );
}
