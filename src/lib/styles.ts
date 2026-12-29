/** Visible keyboard focus for buttons. */
export const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";

/** A small text button centered under a form's main button. */
export const TEXT_BUTTON = `block mx-auto mt-1 min-h-[44px] px-3 text-sm font-medium text-blue-600 hover:text-blue-700 rounded-md transition-colors ${FOCUS_RING}`;

/** A home page text box. The border stays red while an invalid box has focus. */
export function textBoxClasses(isInvalid: boolean) {
  return `w-full px-4 py-3 text-lg border rounded-lg focus:outline-none ${
    isInvalid
      ? "border-red-600 focus:ring-1 focus:ring-red-600"
      : "border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
  }`;
}
