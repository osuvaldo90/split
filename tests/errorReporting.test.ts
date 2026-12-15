import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import { getErrorMessage, isExpectedError } from "../src/lib/errorReporting";

describe("error classification", () => {
  it("treats ConvexError with a string message as expected", () => {
    const error = new ConvexError("That name is already taken");
    expect(isExpectedError(error)).toBe(true);
    expect(getErrorMessage(error, "fallback")).toBe(
      "That name is already taken",
    );
  });

  it("treats unexpected backend errors as reportable and hides details", () => {
    const error = new ConvexError({
      kind: "unexpected",
      message: "x is undefined",
    });
    expect(isExpectedError(error)).toBe(false);
    expect(getErrorMessage(error, "Failed to join bill")).toBe(
      "Failed to join bill",
    );
  });

  it("treats plain errors as reportable", () => {
    const error = new Error("Server Error");
    expect(isExpectedError(error)).toBe(false);
    expect(getErrorMessage(error, "fallback")).toBe("fallback");
  });
});
