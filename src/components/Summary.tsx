import { useState, type ReactNode } from "react";
import { useQuery } from "../lib/convex";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import { useNavigate, useOutletContext } from "react-router";
import { formatDiscount, formatMoney, formatTip } from "../lib/money";
import { FOCUS_RING } from "../lib/styles";
import { useStartAtTop } from "../lib/useStartAtTop";
import { Context } from "../pages/Session";

type Totals = FunctionReturnType<typeof api.participants.getTotals>;
type Person = Totals["participants"][number];

const PRIMARY_BUTTON = `min-h-[44px] px-4 rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors ${FOCUS_RING}`;

export default function Summary() {
  const context: Context = useOutletContext();
  const { session, currentParticipantId, isHost } = context;
  const navigate = useNavigate();
  useStartAtTop();

  const totals = useQuery(api.participants.getTotals, {
    sessionId: session._id,
  });
  const [showYourItems, setShowYourItems] = useState(false);
  const [openPersonId, setOpenPersonId] = useState<string | null>(null);

  const you = totals?.participants.find(
    (p) => p.participantId === currentParticipantId,
  );

  // `you` is also missing until it's known who is looking
  if (!totals || !you) {
    return (
      <div className="text-center py-8">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto"></div>
        <p className="mt-3 text-gray-600">Loading totals...</p>
      </div>
    );
  }

  const goToItems = () => navigate("../items");

  if (totals.itemCount === 0) {
    return (
      <div className="px-8 py-20 text-center">
        <h2 className="text-lg font-semibold text-gray-900">
          Nothing to split yet
        </h2>
        <p className="mt-1 mb-4 text-gray-600">
          Totals show up here once there are items on the bill.
        </p>
        <button type="button" onClick={goToItems} className={PRIMARY_BUTTON}>
          Go to Items
        </button>
      </div>
    );
  }

  const others = totals.participants.filter((p) => p !== you);
  const unclaimedCount = totals.unclaimedItems.length;
  const isTipMissing = totals.tipState === "unset";
  const isFinal = !isTipMissing && unclaimedCount === 0;

  return (
    <div className="p-4 space-y-4">
      {!isFinal && (
        <div className="flex items-center gap-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
          <svg
            aria-hidden="true"
            className="shrink-0 w-5 h-5 text-yellow-600"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
          <div className="flex-1 min-w-0 text-yellow-800">
            <h2 className="font-semibold">Not final yet</h2>
            <p className="text-sm">
              {whatIsMissing(isHost, isTipMissing, unclaimedCount)}
            </p>
          </div>
          {isTipMissing && isHost && (
            <button
              type="button"
              onClick={() =>
                navigate("../taxtip", { state: { focusTip: true } })
              }
              className={`shrink-0 ${PRIMARY_BUTTON}`}
            >
              Set tip
            </button>
          )}
          {!isTipMissing && (
            <button
              type="button"
              onClick={goToItems}
              className={`shrink-0 min-h-[44px] px-4 rounded-md text-sm font-medium bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 transition-colors ${FOCUS_RING}`}
            >
              See items
            </button>
          )}
        </div>
      )}

      {/* Your share */}
      <section
        aria-labelledby="your-share"
        className="p-4 rounded-lg border-2 border-blue-500 bg-blue-50"
      >
        <h2 id="your-share" className="font-semibold text-blue-700">
          {isFinal ? "Your share" : "Your share so far"}
        </h2>
        <p className="text-4xl font-bold text-gray-900">
          {formatMoney(you.total)}
        </p>
        {you.claimedItems.length === 0 ? (
          <>
            <p className="mt-1 mb-3 text-sm text-gray-700">
              You haven't claimed anything yet.
            </p>
            <button
              type="button"
              onClick={goToItems}
              className={PRIMARY_BUTTON}
            >
              Go to Items
            </button>
          </>
        ) : (
          <>
            <div className="mt-3 pt-2 border-t border-blue-200 space-y-1">
              <Row label="Your items">{formatMoney(you.subtotal)}</Row>
              <ExtraRows person={you} totals={totals} />
            </div>
            <button
              type="button"
              aria-expanded={showYourItems}
              onClick={() => setShowYourItems((open) => !open)}
              className={`-mb-2 min-h-[44px] flex items-center gap-1.5 rounded text-sm font-medium text-blue-600 hover:text-blue-700 ${FOCUS_RING}`}
            >
              {showYourItems ? "Hide your items" : "See your items"}
              <Chevron isOpen={showYourItems} />
            </button>
            {showYourItems && (
              <div className="mt-2 pt-3 border-t border-blue-200">
                <ItemList person={you} isYou />
              </div>
            )}
          </>
        )}
      </section>

      {others.length > 0 && (
        <section aria-labelledby="everyone-else">
          <h2 id="everyone-else" className="mb-2 text-sm text-gray-600">
            Everyone else
          </h2>
          <ul className="rounded-lg border border-gray-200 divide-y divide-gray-200">
            {others.map((person) => {
              const isOpen = openPersonId === person.participantId;
              return (
                <li key={person.participantId}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setOpenPersonId(isOpen ? null : person.participantId)
                    }
                    className={`w-full min-h-[48px] px-4 flex items-center gap-2 rounded-lg text-left ${FOCUS_RING}`}
                  >
                    <span
                      className="min-w-0 truncate font-medium text-gray-900"
                      title={person.name}
                    >
                      {person.name}
                    </span>
                    {(person.isHost || person.notJoined) && (
                      <span className="shrink-0 text-xs text-gray-600">
                        {person.isHost ? "host" : "not joined"}
                      </span>
                    )}
                    <span className="shrink-0 ml-auto font-semibold text-gray-900">
                      {formatMoney(person.total)}
                    </span>
                    <Chevron isOpen={isOpen} className="text-gray-400" />
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-4">
                      {person.claimedItems.length === 0 ? (
                        <p className="text-sm text-gray-600">
                          No items claimed yet
                        </p>
                      ) : (
                        <ItemList person={person} />
                      )}
                      <div className="mt-2 pt-2 border-t border-gray-200 space-y-1">
                        <ExtraRows person={person} totals={totals} />
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Whole bill */}
      <div className="flex justify-between items-center gap-3 p-4 bg-gray-100 rounded-lg">
        <div className="min-w-0">
          <h2 className="font-semibold text-gray-800">Whole bill</h2>
          <p className="text-sm text-gray-600">
            {unclaimedCount === 0
              ? "All claimed"
              : `${formatMoney(totals.claimedSoFar)} claimed so far`}
            {isTipMissing && ", before tip"}
          </p>
        </div>
        <span className="shrink-0 text-xl font-bold text-gray-900">
          {formatMoney(totals.wholeBill)}
        </span>
      </div>
    </div>
  );
}

function whatIsMissing(
  isHost: boolean,
  isTipMissing: boolean,
  unclaimedCount: number,
): string {
  const items = unclaimedCount === 1 ? "1 item" : `${unclaimedCount} items`;
  const are = unclaimedCount === 1 ? "is" : "are";
  if (!isTipMissing) return `${items} ${are} unclaimed.`;
  if (unclaimedCount === 0) {
    return isHost ? "The tip isn't set yet." : "The host hasn't set the tip.";
  }
  return isHost
    ? `Tip not set, ${items} unclaimed.`
    : `Tip not set yet, and ${items} ${are} unclaimed.`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-2 text-sm text-gray-700">
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}

/** What a person pays on top of their items. */
function ExtraRows({ person, totals }: { person: Person; totals: Totals }) {
  return (
    <>
      {totals.totalDiscount > 0 && (
        <Row label="Discount">{formatDiscount(person.discount)}</Row>
      )}
      <Row label="Taxes & Fees">
        {totals.fees.length === 0 ? "None added" : formatMoney(person.tax)}
      </Row>
      {totals.tipState === "unset" ? (
        <div className="flex justify-between gap-2 text-sm font-semibold text-amber-700">
          <span>Tip</span>
          <span>{formatTip("unset", 0)}</span>
        </div>
      ) : (
        <Row label="Tip">{formatTip(totals.tipState, person.tip)}</Row>
      )}
    </>
  );
}

function ItemList({
  person,
  isYou = false,
}: {
  person: Person;
  isYou?: boolean;
}) {
  return (
    <ul className="space-y-2">
      {person.claimedItems.map((item) => (
        <li key={item.itemId} className="flex justify-between gap-2 text-sm">
          <div className="min-w-0 break-words">
            <p className="text-gray-800">{item.itemName}</p>
            {item.sharedWith.length > 0 && (
              <p className="text-xs text-gray-600">
                split with {item.sharedWith.join(", ")}
              </p>
            )}
            {isYou && item.claimedBy && (
              <p className="text-xs text-gray-600">
                {item.claimedBy} claimed this for you
              </p>
            )}
          </div>
          <span className="shrink-0 text-gray-700">
            {formatMoney(item.sharePrice)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Chevron({
  isOpen,
  className = "",
}: {
  isOpen: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={`shrink-0 w-4 h-4 transition-transform ${isOpen ? "rotate-180" : ""} ${className}`}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M19 9l-7 7-7-7"
      />
    </svg>
  );
}
