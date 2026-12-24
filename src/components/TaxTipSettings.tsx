import { useState, useEffect, useRef } from "react";
import { useMutation } from "../lib/convex";
import { useOutletContext } from "react-router";
import { api } from "../../convex/_generated/api";
import {
  calculateBillDiscount,
  calculateTipShare,
} from "../../convex/calculations";
import { formatDiscount } from "../lib/money";
import { Context } from "../pages/Session";
import { Id, Doc } from "../../convex/_generated/dataModel";

// Local state for each fee row
interface FeeEditState {
  label: string;
  amount: string;
}

export default function TaxTipSettings() {
  const context: Context = useOutletContext();
  const { session, currentParticipantId, isHost, groupSubtotal, fees } =
    context;

  // Local state for fee editing - keyed by fee ID
  const [feeInputs, setFeeInputs] = useState<Map<string, FeeEditState>>(
    new Map(),
  );

  // Ref to track newly added fee for auto-focus
  const newFeeIdRef = useRef<string | null>(null);
  const newFeeLabelInputRef = useRef<HTMLInputElement | null>(null);

  // Gratuity and tip state (unchanged from before)
  const [gratuityInput, setGratuityInput] = useState(
    session.gratuity !== undefined
      ? (session.gratuity / 100).toFixed(2)
      : "0.00",
  );
  const [tipType, setTipType] = useState<
    "percent_subtotal" | "percent_total" | "manual"
  >(session.tipType ?? "percent_subtotal");
  const [tipInput, setTipInput] = useState(
    session.tipValue !== undefined
      ? tipType === "manual"
        ? (session.tipValue / 100).toFixed(2)
        : session.tipValue.toString()
      : "",
  );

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

  // Sync gratuity and tip when session changes
  useEffect(() => {
    setGratuityInput(
      session.gratuity !== undefined
        ? (session.gratuity / 100).toFixed(2)
        : "0.00",
    );
    const newTipType = session.tipType ?? "percent_subtotal";
    setTipType(newTipType);
    setTipInput(
      session.tipValue !== undefined
        ? newTipType === "manual"
          ? (session.tipValue / 100).toFixed(2)
          : session.tipValue.toString()
        : "",
    );
  }, [session.gratuity, session.tipType, session.tipValue]);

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
  const updateTip = useMutation(api.sessions.updateTip);

  // Discounts share the fees table but have their own section and total
  const feeRows = fees.filter((fee) => fee.kind !== "discount");
  const discountRows = fees.filter((fee) => fee.kind === "discount");
  const appliedDiscount = calculateBillDiscount(discountRows, groupSubtotal);

  // Calculate total fees for preview
  const totalFees = feeRows.reduce(
    (sum: number, fee: Doc<"fees">) => sum + fee.amount,
    0,
  );
  const sections = [
    {
      kind: "fee" as const,
      title: "Taxes & Fees",
      rows: feeRows,
      totalLabel: "Total taxes & fees:",
      total: `$${(totalFees / 100).toFixed(2)}`,
    },
    {
      kind: "discount" as const,
      title: "Discounts",
      rows: discountRows,
      totalLabel: "Total discounts:",
      total: formatDiscount(discountRows.reduce((sum, d) => sum + d.amount, 0)),
    },
  ];
  const currentGratuity = gratuityInput
    ? Math.round(parseFloat(gratuityInput) * 100) || 0
    : 0;
  const currentTipValue = tipInput
    ? tipType === "manual"
      ? Math.round(parseFloat(tipInput) * 100) || 0
      : parseFloat(tipInput) || 0
    : 0;

  // Calculate total tip amount for preview
  const tipPreview = calculateTipShare(
    groupSubtotal,
    totalFees,
    groupSubtotal,
    totalFees,
    tipType,
    currentTipValue,
  );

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
    if (!currentParticipantId) return;
    const newFeeId = await addFee({
      sessionId: session._id,
      participantId: currentParticipantId,
      label: kind === "discount" ? "Discount" : "New fee",
      amount: 0,
      kind,
    });
    newFeeIdRef.current = newFeeId;
  }

  async function handleRemoveFee(feeId: Id<"fees">) {
    if (!currentParticipantId) return;
    await removeFee({
      feeId,
      participantId: currentParticipantId,
    });
  }

  // Tip handlers
  async function handleTipTypeChange(
    newType: "percent_subtotal" | "percent_total" | "manual",
  ) {
    if (!currentParticipantId) return;
    const oldType = tipType;
    setTipType(newType);

    const switchingToManual = newType === "manual" && oldType !== "manual";
    const switchingFromManual = newType !== "manual" && oldType === "manual";

    if (switchingToManual || switchingFromManual) {
      setTipInput("");
      await updateTip({
        sessionId: session._id,
        tipType: newType,
        tipValue: 0,
        participantId: currentParticipantId,
      });
    } else {
      const currentValue = parseFloat(tipInput) || 0;
      await updateTip({
        sessionId: session._id,
        tipType: newType,
        tipValue: currentValue,
        participantId: currentParticipantId,
      });
    }
  }

  async function handleTipBlur() {
    if (!currentParticipantId) return;
    const tipValue =
      tipType === "manual"
        ? Math.round(parseFloat(tipInput) * 100) || 0
        : parseFloat(tipInput) || 0;
    await updateTip({
      sessionId: session._id,
      tipType,
      tipValue,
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
          <div
            key={kind}
            className="p-4 bg-gray-50 dark:bg-gray-800 rounded-lg"
          >
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-semibold text-gray-800 dark:text-gray-100">
                {title}
              </h3>
              {!isHost && (
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  (set by host)
                </span>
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
                          className="flex-1 min-w-0 min-h-[44px] px-3 py-2 border border-gray-300 dark:border-gray-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                        />
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="text-gray-500 dark:text-gray-400">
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
                            className="w-20 min-h-[44px] px-3 py-2 border border-gray-300 dark:border-gray-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                          />
                        </div>
                        <button
                          onClick={() => handleRemoveFee(fee._id)}
                          className="shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400 hover:text-red-500 dark:hover:text-red-400 transition-colors"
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
                        <span className="flex-1 min-w-0 break-words text-gray-700 dark:text-gray-200 text-sm">
                          {fee.label}
                        </span>
                        <span className="shrink-0 font-medium text-gray-900 dark:text-gray-100">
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
                  className="w-full min-h-[44px] py-2 px-2 border-2 border-dashed border-gray-300 dark:border-gray-500 text-gray-600 dark:text-gray-300 rounded-md hover:border-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors text-sm"
                >
                  + Add {kind}
                </button>
              )}

              {/* Empty state for non-host (an empty discounts card is hidden) */}
              {!isHost && rows.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400 italic">
                  No taxes or fees added
                </p>
              )}
            </div>

            {/* A total under a single row would only repeat it */}
            {rows.length > 1 && (
              <div className="mt-3 pt-2 border-t border-gray-200 dark:border-gray-700">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600 dark:text-gray-300">
                    {totalLabel}
                  </span>
                  <span className="font-medium">{total}</span>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* Tip Section */}
      <div className="p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
        <div className="flex justify-between items-center mb-3">
          <h3 className="font-semibold text-gray-800 dark:text-gray-100">
            Tip
          </h3>
          {!isHost && (
            <span className="text-xs text-gray-500 dark:text-gray-400">
              (set by host)
            </span>
          )}
        </div>

        {isHost ? (
          <div className="space-y-4">
            {/* Tip Type Selection */}
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => handleTipTypeChange("percent_subtotal")}
                className={`px-3 py-2 rounded-md text-sm transition-colors ${
                  tipType === "percent_subtotal"
                    ? "bg-blue-500 dark:bg-blue-600 text-white"
                    : "bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-600"
                }`}
              >
                % on subtotal
              </button>
              <button
                onClick={() => handleTipTypeChange("percent_total")}
                className={`px-3 py-2 rounded-md text-sm transition-colors ${
                  tipType === "percent_total"
                    ? "bg-blue-500 dark:bg-blue-600 text-white"
                    : "bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-600"
                }`}
              >
                % on subtotal + tax
              </button>
              <button
                onClick={() => handleTipTypeChange("manual")}
                className={`px-3 py-2 rounded-md text-sm transition-colors ${
                  tipType === "manual"
                    ? "bg-blue-500 dark:bg-blue-600 text-white"
                    : "bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-600"
                }`}
              >
                Manual amount
              </button>
            </div>

            {/* Tip Value Input */}
            <div className="flex items-center gap-2">
              {tipType === "manual" ? (
                <>
                  <span className="text-gray-500 dark:text-gray-400">$</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={tipInput}
                    onChange={(e) =>
                      setTipInput(e.target.value.replace(/[^0-9.]/g, ""))
                    }
                    onBlur={handleTipBlur}
                    onFocus={(e) => e.target.select()}
                    placeholder="0.00"
                    className="w-28 min-h-[44px] px-3 py-2 border border-gray-300 dark:border-gray-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </>
              ) : (
                <>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={tipInput}
                    onChange={(e) =>
                      setTipInput(e.target.value.replace(/[^0-9.]/g, ""))
                    }
                    onBlur={handleTipBlur}
                    onFocus={(e) => e.target.select()}
                    placeholder="0"
                    className="w-20 min-h-[44px] px-3 py-2 border border-gray-300 dark:border-gray-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                  <span className="text-gray-500 dark:text-gray-400">%</span>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {/* Read-only display for non-host */}
            <div className="text-sm text-gray-600 dark:text-gray-300">
              {tipType === "percent_subtotal" &&
                `${tipInput || 0}% on subtotal`}
              {tipType === "percent_total" &&
                `${tipInput || 0}% on subtotal + tax`}
              {tipType === "manual" &&
                `$${tipInput ? parseFloat(tipInput).toFixed(2) : "0.00"} fixed amount`}
            </div>
          </div>
        )}

        {/* Tip Preview */}
        {groupSubtotal > 0 && (
          <div className="mt-3 pt-2 border-t border-gray-200 dark:border-gray-700">
            <div className="flex justify-between text-sm">
              <span className="text-gray-600 dark:text-gray-300">
                Tip total:
              </span>
              <span className="font-medium">
                ${(tipPreview / 100).toFixed(2)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Grand Total Preview */}
      {groupSubtotal > 0 && (
        <div className="p-4 bg-blue-50 dark:bg-blue-950 rounded-lg">
          <div className="flex justify-between items-center">
            <span className="font-semibold text-gray-800 dark:text-gray-100">
              Group Total
            </span>
            <span className="text-xl font-bold text-blue-600 dark:text-blue-400">
              $
              {(
                (groupSubtotal -
                  appliedDiscount +
                  totalFees +
                  currentGratuity +
                  tipPreview) /
                100
              ).toFixed(2)}
            </span>
          </div>
          <div className="mt-1.5 text-sm text-gray-600 dark:text-gray-300 space-y-1">
            <div className="flex justify-between">
              <span>Subtotal:</span>
              <span>${(groupSubtotal / 100).toFixed(2)}</span>
            </div>
            {appliedDiscount > 0 && (
              <div className="flex justify-between">
                <span>Discount:</span>
                <span>{formatDiscount(appliedDiscount)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>Taxes & Fees:</span>
              <span>${(totalFees / 100).toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span>Tip:</span>
              <span>${(tipPreview / 100).toFixed(2)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
