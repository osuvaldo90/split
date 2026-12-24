import { useState, useEffect } from "react";
import { useQuery, useMutation } from "../lib/convex";
import { getErrorMessage } from "../lib/errorReporting";
import { useNavigate, useLocation, Link } from "react-router";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import {
  getStoredParticipant,
  storeParticipant,
  clearParticipant,
} from "../lib/sessionStorage";
import {
  addBillToHistory,
  getBillHistory,
  updateMerchantNameInBillHistory,
  BillHistoryEntry,
} from "../lib/billHistory";
import { getLastUsedName, setLastUsedName } from "../lib/userPreferences";
import { useSpotPicker } from "../lib/useSpotPicker";
import SpotPicker from "../components/SpotPicker";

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
  // Unified name state (used for both create and join)
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [history, setHistory] = useState<BillHistoryEntry[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [isCheckingStored, setIsCheckingStored] = useState(false);
  const [storedParticipantId, setStoredParticipantId] = useState<string | null>(
    null,
  );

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
  const joinSessionMutation = useMutation(api.participants.join);

  // Query session by code (skip when code too short)
  const joinSession = useQuery(
    api.sessions.getByCode,
    code.length >= 6 ? { code } : "skip",
  );

  // Pre-fill name from localStorage on mount
  useEffect(() => {
    const savedName = getLastUsedName();
    if (savedName) {
      setName(savedName);
    }
  }, []);

  // Check localStorage for stored participant when session is found
  useEffect(() => {
    if (joinSession && code.length >= 6) {
      const stored = getStoredParticipant(code);
      if (stored) {
        setStoredParticipantId(stored);
        setIsCheckingStored(true);
      } else {
        setStoredParticipantId(null);
        setIsCheckingStored(false);
      }
    } else {
      setStoredParticipantId(null);
      setIsCheckingStored(false);
    }
  }, [joinSession, code]);

  // Query stored participant to verify it still exists
  const storedParticipant = useQuery(
    api.participants.getById,
    storedParticipantId
      ? { participantId: storedParticipantId as Id<"participants"> }
      : "skip",
  );

  // Handle stored participant verification result (auto-rejoin)
  useEffect(() => {
    if (!isCheckingStored || storedParticipant === undefined) return;

    if (
      storedParticipant &&
      joinSession &&
      storedParticipant.sessionId === joinSession._id
    ) {
      // Participant exists and belongs to this session - auto-redirect
      navigate(`/bill/${code}/items`);
    } else {
      // Participant doesn't exist or belongs to different session - clear storage
      clearParticipant(code);
      setStoredParticipantId(null);
      setIsCheckingStored(false);
    }
  }, [storedParticipant, isCheckingStored, joinSession, code, navigate]);

  // Load bill history on mount
  useEffect(() => {
    setHistory(getBillHistory());
  }, []);

  // Determine session state
  const isValidCode = code.length >= 6;
  const isCheckingSession = isValidCode && joinSession === undefined;
  const sessionFound = joinSession !== undefined && joinSession !== null;
  const sessionNotFound = isValidCode && joinSession === null;

  // Determine button state
  const isJoinMode = isValidCode && sessionFound && !isCheckingStored;
  const canSubmit =
    name.trim().length > 0 && !isSubmitting && !isCheckingStored;

  // People the host added who haven't joined yet, to pick from when joining
  const joinParticipants = useQuery(
    api.participants.listBySession,
    isJoinMode && joinSession ? { sessionId: joinSession._id } : "skip",
  );
  const spotPicker = useSpotPicker({
    participants: joinParticipants,
    name,
    setName,
  });

  // Handle form submission
  async function handleSubmit() {
    if (!name.trim() || isSubmitting) return;

    setIsSubmitting(true);
    setJoinError(null);

    try {
      if (isJoinMode && joinSession) {
        // Join existing bill
        const participantId = await joinSessionMutation({
          sessionId: joinSession._id,
          name: name.trim(),
          placeholderId: spotPicker.placeholderId,
        });
        // Store participant ID for session restoration on future visits
        storeParticipant(joinSession.code, participantId);
        // Save name for future pre-fill
        setLastUsedName(name.trim());
        // Add to bill history for quick access
        addBillToHistory({
          code: joinSession.code,
          participantName: name.trim(),
          participantId,
        });
        navigate(`/bill/${joinSession.code}/items`);
      } else {
        // Create new bill
        const { code: newCode, hostParticipantId } = await createSession({
          hostName: name.trim(),
        });
        // Store host's participant ID for session persistence (enables claiming items)
        storeParticipant(newCode, hostParticipantId);
        // Save name for future pre-fill
        setLastUsedName(name.trim());
        // Add to bill history for quick access
        addBillToHistory({
          code: newCode,
          participantName: name.trim(),
          participantId: hostParticipantId,
        });
        navigate(`/bill/${newCode}/items`);
      }
    } catch (err) {
      // Unexpected failures were already reported by the useMutation wrapper
      setJoinError(
        getErrorMessage(
          err,
          isJoinMode ? "Failed to join bill" : "Failed to create bill",
        ),
      );
      spotPicker.handleJoinError(err);
      setIsSubmitting(false);
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && canSubmit) {
      handleSubmit();
    }
  };

  // Button text and style
  const buttonText = isSubmitting
    ? isJoinMode
      ? "Joining..."
      : "Creating..."
    : isCheckingSession
      ? "Checking..."
      : isJoinMode
        ? "Join Bill"
        : "Start Bill";

  const buttonDisabled =
    !canSubmit || (isValidCode && !sessionFound && !sessionNotFound);

  return (
    <div className="flex flex-col items-center min-h-screen p-6">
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
            Split bills with friends, instantly.
          </p>
        </div>

        {/* Unified form */}
        <div className="space-y-4">
          {/* Name input */}
          <div className="space-y-2">
            <label
              htmlFor="name"
              className="block text-sm font-medium text-gray-700 text-left"
            >
              Your name
            </label>
            <input
              id="name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Enter your name"
              autoComplete="name"
              autoCapitalize="words"
              className="w-full px-4 py-3 text-lg border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>

          {/* Code input (optional) */}
          <div className="space-y-2">
            <label
              htmlFor="code"
              className="block text-sm font-medium text-gray-700 text-left"
            >
              Bill code{" "}
              <span className="text-gray-400 font-normal">(optional)</span>
            </label>
            <input
              id="code"
              type="text"
              value={code}
              onChange={(e) => {
                const newCode = e.target.value.toUpperCase().slice(0, 6);
                setCode(newCode);
                setJoinError(null);
                // A picked spot belongs to the previous bill
                if (newCode !== code) spotPicker.reset();
              }}
              placeholder="ABC123"
              maxLength={6}
              autoComplete="off"
              className="w-full px-4 py-3 text-lg font-mono tracking-widest text-center border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent uppercase"
            />
            {/* Code status message */}
            {isValidCode && (
              <p
                className={`text-sm ${
                  sessionFound
                    ? "text-green-600"
                    : isCheckingSession || isCheckingStored
                      ? "text-gray-500"
                      : "text-red-600"
                }`}
              >
                {isCheckingSession || isCheckingStored
                  ? "Checking..."
                  : sessionFound
                    ? "Bill found!"
                    : "No bill with this code"}
              </p>
            )}
          </div>

          {/* People the host added who haven't joined yet */}
          <SpotPicker picker={spotPicker} name={name} />

          {/* Error display */}
          {joinError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-red-600 text-sm">{joinError}</p>
            </div>
          )}

          {/* Smart button */}
          <button
            onClick={handleSubmit}
            disabled={buttonDisabled}
            className={`w-full py-4 text-lg font-semibold text-white rounded-lg transition-colors ${
              isJoinMode
                ? "bg-blue-500 hover:bg-blue-600 active:bg-blue-700"
                : "bg-blue-600 hover:bg-blue-700 active:bg-blue-800"
            } disabled:bg-gray-300 disabled:cursor-not-allowed`}
          >
            {buttonText}
          </button>
        </div>

        {/* Bill history section */}
        {history.length > 0 && (
          <div className="mt-8 space-y-3">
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
                    <div className="flex flex-col items-start">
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

      {/* Below the content in normal flow, so it never covers a button */}
      <a
        href="https://github.com/osuvaldo90/split"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-8 inline-flex items-center gap-2 min-h-[44px] px-3 text-sm text-gray-500 hover:text-gray-700 rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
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
    </div>
  );
}
