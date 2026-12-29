import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { useMutation } from "../lib/convex";
import { useLocation, useNavigate, useOutletContext } from "react-router";
import { api } from "../../convex/_generated/api";
import { calculateBill, readTip } from "../../convex/calculations";
import { formatDiscount, formatMoney, formatTip } from "../lib/money";
import { FOCUS_RING } from "../lib/styles";
import { useStartAtTop } from "../lib/useStartAtTop";
import { useTipEditor } from "../lib/useTipEditor";
import { Context } from "../pages/Session";
import { Id, Doc } from "../../convex/_generated/dataModel";

// Local state for each fee row
interface FeeEditState {
  label: string;
  amount: string;
}

type LoadedContext = Context & { fees: Doc<"fees">[] };

export default function TaxTipSettings() {
  const context: Context = useOutletContext();
  const { currentParticipantId, items, fees } = context;

  // Until it's known who is looking, the host would see the guest's view
  if (!currentParticipantId || !items || !fees) {
    return (
      <div className="text-center py-8">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto"></div>
        <p className="mt-3 text-gray-600">Loading tax & tip...</p>
      </div>
    );
  }
  return <TaxTipForm context={{ ...context, fees }} />;
}

function TaxTipForm({ context }: { context: LoadedContext }) {
  const { session, currentParticipantId, isHost, items, fees } = context;

  // Local state for fee editing - keyed by fee ID
  const [feeInputs, setFeeInputs] = useState<Map<string, FeeEditState>>(
    new Map(),
  );

  // Ref to track newly added fee for auto-focus
  const newFeeIdRef = useRef<string | null>(null);
  const newFeeLabelInputRef = useRef<HTMLInputElement | null>(null);

  // Which add button is waiting for the server, which can take long with a bad
  // connection. The ref also stops a second tap before the next render.
  const [addingKind, setAddingKind] = useState<"fee" | "discount" | null>(null);
  const addingRef = useRef(false);

  const tip = useTipEditor(session, currentParticipantId);
  const tipInputRef = useRef<HTMLInputElement | null>(null);

  // Before the effect below, which scrolls to the tip box
  useStartAtTop();

  // "Set tip" on Totals lands in the tip box. Clearing the state makes it
  // happen once, not again on a refresh or when going back.
  const location = useLocation();
  const navigate = useNavigate();
  useLayoutEffect(() => {
    if (!location.state?.focusTip) return;
    tipInputRef.current?.focus({ preventScroll: true });
    // Centered, so it isn't behind the header or the tab bar
    tipInputRef.current?.scrollIntoView({ block: "center" });
    navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);

  // Sync fee inputs when fees change externally
  useEffect(() => {
    const newInputs = new Map<string, FeeEditState>();
    for (const fee of fees) {
      const existing = feeInputs.get(fee._id);
      // Only update if the value changed externally (not during local editing)
      if (
        !existing ||
        (existing.label === fee.label &&
          existing.amount === (fee.amount / 100).toFixed(2))
      ) {
        newInputs.set(fee._id, {
          label: fee.label,
          amount: (fee.amount / 100).toFixed(2),
        });
      } else {
        newInputs.set(fee._id, existing);
      }
    }
    setFeeInputs(newInputs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fees]);

  // Auto-focus newly added fee label input
  useEffect(() => {
    if (newFeeIdRef.current && newFeeLabelInputRef.current) {
      newFeeLabelInputRef.current.focus();
      newFeeLabelInputRef.current.select();
      newFeeIdRef.current = null;
    }
  }, [feeInputs]);

  // Mutations
  const addFee = useMutation(api.fees.add);
  const updateFee = useMutation(api.fees.update);
  const removeFee = useMutation(api.fees.remove);

  // Discounts share the fees table but have their own section and total
  const feeRows = fees.filter((fee) => fee.kind !== "discount");
  const discountRows = fees.filter((fee) => fee.kind === "discount");

  // Follows what is in the tip box while the host types
  const { tipState } = readTip(tip);
  const isPercent = tip.tipType !== "manual";
  const tipsOnTotal = tip.tipType === "percent_total";
  const tipBase = tipsOnTotal ? "total" : "items subtotal";
  const bill = calculateBill({
    items,
    fees,
    tipType: tip.tipType,
    tipValue: tip.tipValue,
  });
  const sections = [
    {
      kind: "fee" as const,
      title: "Taxes & Fees",
      rows: feeRows,
      totalLabel: "Total taxes & fees:",
      total: formatMoney(bill.fees),
    },
    {
      kind: "discount" as const,
      title: "Discounts",
      rows: discountRows,
      totalLabel: "Total discounts:",
      total: formatDiscount(discountRows.reduce((sum, d) => sum + d.amount, 0)),
    },
  ];

  // Fee handlers
  function handleFeeInputChange(
    feeId: string,
    field: "label" | "amount",
    value: string,
  ) {
    setFeeInputs((prev) => {
      const newMap = new Map(prev);
      const existing = newMap.get(feeId) || { label: "", amount: "0.00" };
      newMap.set(feeId, {
        ...existing,
        [field]: field === "amount" ? value.replace(/[^0-9.]/g, "") : value,
      });
      return newMap;
    });
  }

  async function handleFeeBlur(feeId: Id<"fees">, field: "label" | "amount") {
    if (!currentParticipantId) return;
    const input = feeInputs.get(feeId);
    if (!input) return;

    if (field === "label") {
      await updateFee({
        feeId,
        participantId: currentParticipantId,
        label: input.label,
      });
    } else {
      const amountInCents = Math.round(parseFloat(input.amount) * 100) || 0;
      handleFeeInputChange(feeId, "amount", (amountInCents / 100).toFixed(2));
      await updateFee({
        feeId,
        participantId: currentParticipantId,
        amount: amountInCents,
      });
    }
  }

  async function handleAddFee(kind: "fee" | "discount") {
    if (!currentParticipantId || addingRef.current) return;
    addingRef.current = true;
    setAddingKind(kind);
    try {
      const newFeeId = await addFee({
        sessionId: session._id,
        participantId: currentParticipantId,
        label: kind === "discount" ? "Discount" : "New fee",
        amount: 0,
        kind,
      });
      newFeeIdRef.current = newFeeId;
    } finally {
      addingRef.current = false;
      setAddingKind(null);
    }
  }

  async function handleRemoveFee(feeId: Id<"fees">) {
    if (!currentParticipantId) return;
    await removeFee({
      feeId,
      participantId: currentParticipantId,
    });
  }

  return (
    <div className="p-4 space-y-4">
      {/* Taxes & Fees and Discounts Sections */}
      {sections.map(({ kind, title, rows, totalLabel, total }) => {
        const isDiscount = kind === "discount";
        // Guests only see the discounts card when there is a discount
        if (isDiscount && !isHost && rows.length === 0) return null;

        return (
          <div key={kind} className="p-4 bg-gray-50 rounded-lg">
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-gray-800">{title}</h3>
              {!isHost && (
                <span className="text-xs text-gray-500">(set by host)</span>
              )}
            </div>

            <div className="space-y-2">
              {rows.map((fee: Doc<"fees">) => {
                const input = feeInputs.get(fee._id) || {
                  label: fee.label,
                  amount: (fee.amount / 100).toFixed(2),
                };
                const isLastAdded = fee._id === newFeeIdRef.current;
                // Synthetic legacy fees should always render as read-only
                const isLegacyFee =
                  typeof fee._id === "string" && fee._id.startsWith("legacy-");

                return (
                  <div key={fee._id} className="flex items-center gap-2">
                    {isHost && !isLegacyFee ? (
                      <>
                        <input
                          ref={isLastAdded ? newFeeLabelInputRef : null}
                          type="text"
                          value={input.label}
                          onChange={(e) =>
                            handleFeeInputChange(
                              fee._id,
                              "label",
                              e.target.value,
                            )
                          }
                          onBlur={() => handleFeeBlur(fee._id, "label")}
                          onFocus={(e) => e.target.select()}
                          placeholder="Label"
                          className="flex-1 min-w-0 min-h-[44px] px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                        />
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="text-gray-500">
                            {isDiscount ? "-$" : "$"}
                          </span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={input.amount}
                            onChange={(e) =>
                              handleFeeInputChange(
                                fee._id,
                                "amount",
                                e.target.value,
                              )
                            }
                            onBlur={() => handleFeeBlur(fee._id, "amount")}
                            onFocus={(e) => e.target.select()}
                            placeholder="0.00"
                            aria-label={`${fee.label} amount`}
                            className="w-20 min-h-[44px] px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                          />
                        </div>
                        <button
                          onClick={() => handleRemoveFee(fee._id)}
                          className="shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400 hover:text-red-500 transition-colors"
                          aria-label={`Remove ${fee.label}`}
                        >
                          <svg
                            className="w-5 h-5"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M6 18L18 6M6 6l12 12"
                            />
                          </svg>
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="flex-1 min-w-0 break-words text-gray-700 text-sm">
                          {fee.label}
                        </span>
                        <span className="shrink-0 font-medium text-gray-900">
                          {isDiscount
                            ? formatDiscount(fee.amount)
                            : `$${(fee.amount / 100).toFixed(2)}`}
                        </span>
                      </>
                    )}
                  </div>
                );
              })}

              {/* Add button (host only) */}
              {isHost && (
                <button
                  onClick={() => handleAddFee(kind)}
                  disabled={addingKind !== null}
                  className="w-full min-h-[44px] py-2 px-2 border-2 border-dashed border-gray-300 text-gray-600 rounded-md hover:border-gray-400 hover:text-gray-700 transition-colors text-sm disabled:opacity-50"
                >
                  {addingKind === kind ? "Adding..." : `+ Add ${kind}`}
                </button>
              )}

              {/* Empty state for non-host (an empty discounts card is hidden) */}
              {!isHost && rows.length === 0 && (
                <p className="text-sm text-gray-500 italic">
                  No taxes or fees added
                </p>
              )}
            </div>

            {/* A total under a single row would only repeat it */}
            {rows.length > 1 && (
              <div className="mt-3 pt-2 border-t border-gray-200">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">{totalLabel}</span>
                  <span className="font-medium">{total}</span>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* Tip Section */}
      <div className="p-4 bg-gray-50 rounded-lg">
        <div className="flex justify-between items-center mb-3">
          <h3 className="font-semibold text-gray-800">Tip</h3>
          {!isHost ? (
            <span className="text-xs text-gray-500">(set by host)</span>
          ) : tipState === "unset" ? (
            <span className="text-sm font-semibold text-amber-700">
              Not set yet
            </span>
          ) : tipState === "none" ? (
            <span className="text-sm font-medium text-gray-700">No tip</span>
          ) : null}
        </div>

        {isHost ? (
          <>
            <div className="flex items-center gap-2">
              <input
                ref={tipInputRef}
                type="text"
                inputMode="decimal"
                value={tip.text}
                onChange={(e) => tip.setText(e.target.value)}
                onBlur={tip.save}
                onFocus={(e) => e.target.select()}
                aria-label={isPercent ? "Tip in percent" : "Tip in dollars"}
                aria-describedby="tip-hint tip-error"
                className="flex-1 min-w-0 min-h-[48px] px-3 py-2 bg-white border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-lg"
              />
              <div
                role="group"
                aria-label="Tip unit"
                className="grid grid-cols-2 shrink-0 w-28 p-0.5 bg-gray-200 rounded-md"
              >
                {(
                  [
                    ["percent", "%", "Percent (%)", isPercent],
                    ["dollars", "$", "Dollars ($)", !isPercent],
                  ] as const
                ).map(([unit, symbol, label, isSelected]) => (
                  <button
                    key={unit}
                    type="button"
                    onClick={() => tip.switchUnit(unit)}
                    aria-label={label}
                    aria-pressed={isSelected}
                    className={`min-h-[44px] rounded font-medium transition-colors ${FOCUS_RING} ${
                      isSelected
                        ? "bg-blue-600 text-white"
                        : "text-gray-700 hover:bg-gray-300"
                    }`}
                  >
                    {symbol}
                  </button>
                ))}
              </div>
            </div>

            {tip.error && (
              <p
                id="tip-error"
                role="alert"
                className="mt-2 text-sm text-red-600"
              >
                {tip.error}
              </p>
            )}

            {tipState === "unset" && (
              <p id="tip-hint" className="mt-2 text-sm text-gray-600">
                Enter 0 for no tip.
              </p>
            )}

            {isPercent && tipState === "set" && (
              <button
                type="button"
                role="switch"
                // The visible words change with the position, but a switch's
                // name must not: "Tip on items subtotal, off" would be wrong
                aria-label="Tip on total"
                aria-checked={tipsOnTotal}
                onClick={() => tip.setTipOnTotal(!tipsOnTotal)}
                className={`mt-1 w-full min-h-[44px] flex items-center justify-between gap-3 rounded-md text-left text-sm text-gray-700 ${FOCUS_RING}`}
              >
                Tip on {tipBase}
                {/* Blue either way: both positions are a choice, not an "off" */}
                <span
                  aria-hidden="true"
                  className="shrink-0 w-11 h-6 p-0.5 rounded-full bg-blue-600"
                >
                  <span
                    className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      tipsOnTotal ? "translate-x-5" : ""
                    }`}
                  />
                </span>
              </button>
            )}
          </>
        ) : (
          <p
            className={`text-sm ${
              tipState === "unset"
                ? "font-semibold text-amber-700"
                : "text-gray-600"
            }`}
          >
            {tipState !== "set"
              ? formatTip(tipState, 0)
              : !isPercent
                ? "Set amount"
                : `${tip.tipValue}% of ${tipBase}`}
          </p>
        )}

        {/* A percentage has nothing to work on until there are items */}
        {tipState === "set" && (!isPercent || items.length > 0) && (
          <div className="mt-2 pt-2 border-t border-gray-200">
            <div className="flex justify-between text-sm">
              <span className="text-gray-600">Tip total:</span>
              <span className="font-medium">{formatMoney(bill.tip)}</span>
            </div>
          </div>
        )}
      </div>

      {/* Whole Bill */}
      {items.length > 0 && (
        <div className="p-4 bg-blue-50 rounded-lg">
          <div className="flex justify-between items-center gap-2">
            <span className="font-semibold text-gray-800">
              {tipState === "unset" ? "Whole bill before tip" : "Whole bill"}
            </span>
            <span className="text-xl font-bold text-blue-600">
              {formatMoney(bill.total)}
            </span>
          </div>
          <div className="mt-1.5 text-sm text-gray-600 space-y-1">
            <div className="flex justify-between">
              <span>Subtotal:</span>
              <span>{formatMoney(bill.subtotal)}</span>
            </div>
            {bill.discount > 0 && (
              <div className="flex justify-between">
                <span>Discount:</span>
                <span>{formatDiscount(bill.discount)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>Taxes & Fees:</span>
              <span>{formatMoney(bill.fees)}</span>
            </div>
            <div
              className={`flex justify-between ${
                tipState === "unset" ? "text-amber-700" : ""
              }`}
            >
              <span>Tip:</span>
              <span>{formatTip(tipState, bill.tip)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
