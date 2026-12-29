import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { useParams, Link, Outlet, useNavigate } from "react-router";
import { useQuery } from "../lib/convex";
import { api } from "../../convex/_generated/api";
import { Id, Doc } from "../../convex/_generated/dataModel";
import { withLegacyFees } from "../../convex/calculations";
import JoinGate from "../components/JoinGate";
import JoinToast from "../components/JoinToast";
import QrCodeButton from "../components/QrCodeButton";
import TabNavigation from "../components/TabNavigation";
import { useReceiptScan, type ReceiptScan } from "../lib/useReceiptScan";
import { getStoredParticipant, clearParticipant } from "../lib/sessionStorage";
import {
  removeBillFromHistory,
  updateMerchantNameInBillHistory,
} from "../lib/billHistory";

export interface Context {
  /** Undefined while loading; includes read-only "legacy-" rows */
  fees: Doc<"fees">[] | undefined;
  participants: Doc<"participants">[];
  session: Doc<"sessions">;
  items: Doc<"items">[];
  isHost: boolean;
  groupSubtotal: number;
  claims: Doc<"claims">[];
  currentParticipantId: Id<"participants">;
  receiptScan: ReceiptScan;
}

export default function Session() {
  const { code } = useParams<{ code: string }>();

  // State to track participant ID after just joining (before localStorage is read again)
  const [justJoinedParticipantId, setJustJoinedParticipantId] =
    useState<Id<"participants"> | null>(null);

  // Fetch session by code
  const session = useQuery(api.sessions.getByCode, code ? { code } : "skip");

  // Get stored participant ID from sessionStorage
  const storedParticipantId = useMemo(() => {
    if (!code) return null;
    return getStoredParticipant(code);
  }, [code]);

  // Use justJoinedParticipantId if set, otherwise use stored
  const effectiveStoredParticipantId =
    justJoinedParticipantId ?? storedParticipantId;

  // Fetch current participant data
  const currentParticipant = useQuery(
    api.participants.getById,
    effectiveStoredParticipantId
      ? { participantId: effectiveStoredParticipantId as Id<"participants"> }
      : "skip",
  );

  // The participant record last seen for this bill. If the record later
  // disappears (the host removed them), that's a removal, unlike a stored ID
  // that was never valid (e.g. stale), which shows the join gate as before.
  // undefined (still loading) is never treated as removal.
  const [seenParticipantId, setSeenParticipantId] = useState<string | null>(
    null,
  );
  if (currentParticipant && currentParticipant._id !== seenParticipantId) {
    setSeenParticipantId(currentParticipant._id);
  }
  const wasRemoved =
    currentParticipant === null &&
    seenParticipantId !== null &&
    seenParticipantId === effectiveStoredParticipantId;

  const navigate = useNavigate();
  useEffect(() => {
    if (!wasRemoved || !code) return;
    clearParticipant(code);
    removeBillFromHistory(code);
    navigate("/", { replace: true, state: { removedFromBill: code } });
  }, [wasRemoved, code, navigate]);

  // Derive current participant info (null if not joined)
  const currentParticipantId = currentParticipant?._id ?? null;
  const isHost = currentParticipant?.isHost ?? false;

  // Keep the restaurant name in this person's bill history up to date. Waits
  // for the participant because joining is what adds the history entry, and
  // the name can already be loaded before that.
  const billCode = session?.code;
  const merchant = session?.merchant;
  useEffect(() => {
    if (!currentParticipantId || !billCode || !merchant) return;
    updateMerchantNameInBillHistory(billCode, merchant);
  }, [currentParticipantId, billCode, merchant]);

  // Fetch items for this session
  const items = useQuery(
    api.items.listBySession,
    session ? { sessionId: session._id } : "skip",
  );

  const receiptScan = useReceiptScan(
    session?._id,
    currentParticipantId,
    items?.length,
  );

  // Fetch participants for this session
  const participants = useQuery(
    api.participants.listBySession,
    session ? { sessionId: session._id } : "skip",
  );

  // Fetch claims for this session
  const claims = useQuery(
    api.claims.listBySession,
    session ? { sessionId: session._id } : "skip",
  );

  // Fetch fees for this session
  const fees = useQuery(
    api.fees.listBySession,
    session ? { sessionId: session._id } : "skip",
  );

  // Old bills keep their tax and gratuity on the session. Show those as fees
  // too, with "legacy-" IDs since they have no row in the fees table.
  const displayFees = useMemo(
    () =>
      fees &&
      (withLegacyFees(fees, {
        tax: session?.tax,
        gratuity: session?.gratuity,
      }) as Doc<"fees">[]),
    [fees, session?.tax, session?.gratuity],
  );

  // Copy code state
  const [copied, setCopied] = useState(false);

  // Height of the sticky header, so content pinned below it (the Items tab's
  // "Claiming for" banner) can use top: var(--session-header-height)
  const [headerHeight, setHeaderHeight] = useState<number | null>(null);
  const headerRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const update = () => setHeaderHeight(el.getBoundingClientRect().height);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Track join notifications
  const [joinToasts, setJoinToasts] = useState<
    Array<{ id: string; name: string }>
  >([]);
  const mountTimeRef = useRef(Date.now());
  // Participant ID -> still a host-added placeholder, from the last update
  const previousParticipantsRef = useRef<Map<string, boolean>>(new Map());

  // Calculate unclaimed count for tab badge
  const unclaimedCount = useMemo(() => {
    if (!items || !claims) return 0;
    const claimedItemIds = new Set(claims.map((c) => c.itemId));
    return items.filter((item) => !claimedItemIds.has(item._id)).length;
  }, [items, claims]);

  // Calculate group subtotal for TaxTipSettings
  const groupSubtotal = useMemo(() => {
    if (!items) return 0;
    return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  }, [items]);

  // Detect new participants who joined after page load
  useEffect(() => {
    if (!participants) return;

    const prev = previousParticipantsRef.current;

    // Find new participants (not in previous set and joined after mount).
    // People the host adds haven't joined yet, so they get no toast; they
    // get one when someone takes their spot by joining.
    const newParticipants = participants.filter(
      (p) =>
        prev.size > 0 && // Skip initial load
        p.addedByHost !== true &&
        (prev.has(p._id)
          ? prev.get(p._id) === true
          : p.joinedAt > mountTimeRef.current),
    );

    // Queue toasts for new participants
    if (newParticipants.length > 0) {
      const newToasts = newParticipants.map((p) => ({
        id: p._id,
        name: p.name,
      }));
      setJoinToasts((prev) => [...prev, ...newToasts]);
    }

    // Update ref for next comparison
    previousParticipantsRef.current = new Map(
      participants.map((p) => [p._id, p.addedByHost === true]),
    );
  }, [participants]);

  // Loading state
  if (session === undefined) {
    return (
      <div className="p-4">
        <p className="text-gray-500">Loading bill...</p>
      </div>
    );
  }

  // Session not found
  if (session === null) {
    return (
      <div className="p-4 text-center">
        <h1 className="text-xl font-semibold text-gray-900 mb-2">
          Bill Not Found
        </h1>
        <p className="text-gray-600 mb-4">
          Code "{code}" doesn't match any active bill. It might have expired or
          there's a typo.
        </p>
        <Link to="/" className="text-blue-500 hover:text-blue-600 font-medium">
          ← Start a new bill
        </Link>
      </div>
    );
  }

  // Removed by the host: the effect above sends them home
  if (wasRemoved) {
    return (
      <div className="p-4">
        <p className="text-gray-500">Leaving bill...</p>
      </div>
    );
  }

  // Determine if user needs to join:
  // - No stored participant ID means they've never joined
  // - Stored ID exists but currentParticipant is null means it was invalid (stale/wrong session)
  // - currentParticipant undefined means still loading - don't show gate yet
  const needsToJoin =
    effectiveStoredParticipantId === null ||
    (effectiveStoredParticipantId !== null && currentParticipant === null);

  // Show join gate for non-participants
  if (needsToJoin) {
    // Find host name for display
    const hostParticipant = participants?.find((p) => p.isHost);
    const hostName = hostParticipant?.name ?? "Host";

    return (
      <JoinGate
        session={{ _id: session._id, code: session.code, hostName }}
        participants={participants}
        onJoined={(participantId) => {
          setJustJoinedParticipantId(participantId);
        }}
      />
    );
  }

  // Handle dismissing a join toast
  function handleDismissToast(id: string) {
    setJoinToasts((prev) => prev.filter((t) => t.id !== id));
  }

  // Handle copying session code to clipboard
  async function handleCopyCode() {
    try {
      const shareUrl = `${window.location.host}/bill/${session?.code}`;
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  }

  return (
    <div
      style={
        headerHeight !== null
          ? ({
              "--session-header-height": `${headerHeight}px`,
            } as React.CSSProperties)
          : undefined
      }
    >
      {/* Join notifications */}
      {joinToasts.slice(0, 1).map((toast) => (
        <JoinToast
          key={toast.id}
          name={toast.name}
          onDismiss={() => handleDismissToast(toast.id)}
        />
      ))}

      {/* Session Header */}
      <div
        ref={headerRef}
        className="sticky top-0 z-10 w-full bg-blue-50 border-b border-blue-100 flex items-center"
      >
        {/* Back button */}
        <Link
          to="/"
          className="flex items-center gap-1 px-4 py-4 text-blue-600 hover:text-blue-800 active:text-blue-900 shrink-0"
          aria-label="Back to home"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
          <span className="text-sm font-medium">Bills</span>
        </Link>

        {/* Tappable Session Code */}
        <button
          onClick={handleCopyCode}
          className="flex-1 py-4 text-center active:bg-blue-100 transition-colors"
        >
          <span className="text-2xl font-mono font-bold tracking-widest text-blue-600">
            {session.code}
          </span>
          <p className="text-xs text-blue-500 mt-1">
            {copied ? "Copied!" : "tap to copy URL"}
          </p>
        </button>

        {/* Also balances the back button's width, keeping the code centered */}
        <QrCodeButton code={session.code} />
      </div>

      {/* Bottom padding keeps the end of each tab clear of the fixed tab bar.
          Layout's <main> already adds the safe-area inset. */}
      <div className="pb-16">
        <Outlet
          key={session._id}
          context={{
            participants,
            items,
            session,
            claims,
            currentParticipantId,
            isHost,
            groupSubtotal,
            fees: displayFees,
            receiptScan,
          }}
        />
      </div>

      {/* Fixed Bottom Tab Navigation */}
      <TabNavigation unclaimedCount={unclaimedCount} />
    </div>
  );
}
