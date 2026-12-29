import { useState, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useQuery, useMutation } from "../lib/convex";
import { getErrorMessage } from "../lib/errorReporting";
import { useNavigate, useLocation, Link } from "react-router";
import { api } from "../../convex/_generated/api";
import { storeParticipant } from "../lib/sessionStorage";
import {
  addBillToHistory,
  getBillHistory,
  updateMerchantNameInBillHistory,
  BillHistoryEntry,
} from "../lib/billHistory";
import { getLastUsedName, setLastUsedName } from "../lib/userPreferences";
import { FOCUS_RING, TEXT_BUTTON, textBoxClasses } from "../lib/styles";
import BillCodeForm from "../components/BillCodeForm";
import { ConnectionStrip } from "../components/ConnectionStatus";

// A recent bill's restaurant name, or its code if it has none. A bill saved
// without a name may have been scanned since, so look it up and save it.
function BillName({ bill }: { bill: BillHistoryEntry }) {
  const session = useQuery(
    api.sessions.getByCode,
    bill.merchant ? "skip" : { code: bill.code },
  );
  const foundMerchant = session?.merchant;

  useEffect(() => {
    if (foundMerchant) {
      updateMerchantNameInBillHistory(bill.code, foundMerchant);
    }
  }, [bill.code, foundMerchant]);

  return <>{bill.merchant || foundMerchant || `Bill ${bill.code}`}</>;
}

export default function Home() {
  // Kept here so it survives a visit to the code step
  const [name, setName] = useState(() => getLastUsedName() ?? "");
  const [nameMissing, setNameMissing] = useState(false);
  const [history, setHistory] = useState<BillHistoryEntry[]>([]);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // The code step takes the place of the name box and Start Bill. It has no
  // address of its own, so a reload shows the name box again.
  const [showCodeStep, setShowCodeStep] = useState(false);

  const nameRef = useRef<HTMLInputElement>(null);
  const codeStepButtonRef = useRef<HTMLButtonElement>(null);

  const navigate = useNavigate();
  const location = useLocation();

  // Set when the host removed this person from a bill (see Session.tsx)
  const [removedFromBill, setRemovedFromBill] = useState<string | null>(
    () =>
      (location.state as { removedFromBill?: string } | null)
        ?.removedFromBill ?? null,
  );

  // Drop the router state so a reload doesn't show the notice again
  useEffect(() => {
    if (
      (location.state as { removedFromBill?: string } | null)?.removedFromBill
    ) {
      navigate(location.pathname, { replace: true, state: null });
    }
    // Only on mount: the notice is already in local state
  }, []);

  // Hide the notice after a few seconds
  useEffect(() => {
    if (!removedFromBill) return;
    const timer = setTimeout(() => setRemovedFromBill(null), 6000);
    return () => clearTimeout(timer);
  }, [removedFromBill]);
  const createSession = useMutation(api.sessions.create);

  // Load bill history on mount
  useEffect(() => {
    setHistory(getBillHistory());
  }, []);

  async function handleStart() {
    if (isCreating) return;
    setCreateError(null);

    if (!name.trim()) {
      // Render the message first, so the box is read out with it. Focusing
      // within the tap also lets iPhones open the keyboard.
      flushSync(() => setNameMissing(true));
      nameRef.current?.focus();
      return;
    }

    setIsCreating(true);
    try {
      const { code, hostParticipantId } = await createSession({
        hostName: name.trim(),
      });
      // Store host's participant ID for session persistence (enables claiming items)
      storeParticipant(code, hostParticipantId);
      // Save name for future pre-fill
      setLastUsedName(name.trim());
      // Add to bill history for quick access
      addBillToHistory({
        code,
        participantName: name.trim(),
        participantId: hostParticipantId,
      });
      navigate(`/bill/${code}/items`);
    } catch (err) {
      // Unexpected failures were already reported by the useMutation wrapper
      setCreateError(getErrorMessage(err, "Failed to create bill"));
      setIsCreating(false);
    }
  }

  function handleOpenCodeStep() {
    if (isCreating) return;
    // The code box focuses itself when it appears. flushSync keeps that within
    // the tap, or iPhones don't open the keyboard.
    flushSync(() => {
      setNameMissing(false);
      setCreateError(null);
      setShowCodeStep(true);
    });
  }

  function handleCloseCodeStep() {
    flushSync(() => setShowCodeStep(false));
    codeStepButtonRef.current?.focus();
  }

  return (
    <div className="flex flex-col items-center min-h-screen p-6">
      {/* Over the empty space above the GitHub link. Scrolls with the page, so
          it never covers anything either. */}
      <ConnectionStrip className="absolute top-0 left-0 right-0" />

      {/* Above the content in normal flow, so it never covers anything */}
      <a
        href="https://github.com/osuvaldo90/split"
        target="_blank"
        rel="noopener noreferrer"
        className="mb-8 inline-flex items-center gap-2 min-h-[44px] px-3 text-sm text-gray-500 hover:text-gray-700 rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <svg
          viewBox="0 0 16 16"
          className="w-4 h-4"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
        </svg>
        View on GitHub
      </a>

      <div className="my-auto w-full max-w-md text-center space-y-8">
        {removedFromBill && (
          <div
            role="status"
            className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800"
          >
            The host removed you from bill{" "}
            <span className="font-mono font-semibold">{removedFromBill}</span>.
          </div>
        )}

        {/* App branding */}
        <div className="space-y-2">
          <h1 className="text-4xl font-bold text-gray-900">Split</h1>
          <p className="text-lg text-gray-600">
            Scan the receipt, tap what you had.
          </p>
        </div>

        {showCodeStep ? (
          <BillCodeForm
            onFound={(code) =>
              // The join page fills in the name typed here (see JoinGate.tsx)
              navigate(`/bill/${code}/items`, { state: { joinName: name } })
            }
            onClose={handleCloseCodeStep}
          />
        ) : (
          <div className="space-y-4">
            <div>
              <label
                htmlFor="name"
                className="block mb-2 text-sm font-medium text-gray-700 text-left"
              >
                Your name
              </label>
              <input
                ref={nameRef}
                id="name"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameMissing(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleStart();
                }}
                placeholder="Enter your name"
                autoComplete="name"
                autoCapitalize="words"
                aria-invalid={nameMissing}
                aria-describedby="name-message"
                className={textBoxClasses(nameMissing)}
              />
              {/* Always on the page, so a new message is announced */}
              <div id="name-message" aria-live="polite">
                {nameMissing && (
                  <p className="mt-2 text-sm text-left text-red-600">
                    Enter your name to start a bill.
                  </p>
                )}
              </div>
            </div>

            <div>
              {/* Always on the page, so a new error is announced */}
              <div role="alert">
                {createError && (
                  <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg">
                    <p className="text-red-600 text-sm">{createError}</p>
                  </div>
                )}
              </div>

              {/* aria-disabled, not disabled, which would drop the focus */}
              <button
                type="button"
                onClick={handleStart}
                aria-disabled={isCreating}
                className={`w-full py-4 text-lg font-semibold text-white rounded-lg transition-colors ${FOCUS_RING} ${
                  isCreating
                    ? "bg-gray-300 cursor-not-allowed"
                    : "bg-blue-600 hover:bg-blue-700 active:bg-blue-800"
                }`}
              >
                {isCreating ? "Creating..." : "Start Bill"}
              </button>
              <button
                ref={codeStepButtonRef}
                type="button"
                onClick={handleOpenCodeStep}
                aria-disabled={isCreating}
                className={TEXT_BUTTON}
              >
                Have a bill code?
              </button>
            </div>
          </div>
        )}

        {/* Bill history section */}
        {history.length > 0 && (
          <div className="-mt-4 space-y-3">
            <h2 className="text-sm font-medium text-gray-500 uppercase tracking-wide">
              Recent Bills
            </h2>
            <div className="space-y-2">
              {history.map((bill) => (
                <Link
                  key={bill.code}
                  to={`/bill/${bill.code}/items`}
                  className="block p-3 bg-gray-50 rounded-lg hover:bg-gray-100 transition-colors"
                >
                  <div className="flex justify-between items-center">
                    <div className="min-w-0 text-left break-words">
                      <div className="font-medium text-gray-900">
                        <BillName bill={bill} />
                      </div>
                      <div className="text-sm text-gray-500">
                        {new Date(bill.createdAt).toLocaleDateString()}
                      </div>
                    </div>
                    {bill.total && (
                      <div className="text-lg font-semibold text-gray-900">
                        ${(bill.total / 100).toFixed(2)}
                      </div>
                    )}
                  </div>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
