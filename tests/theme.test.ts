// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import indexHtml from "../index.html?raw";
import {
  initTheme,
  parseThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
} from "../src/lib/theme";

const inlineScript = indexHtml.match(/<script>([\s\S]*?)<\/script>/)![1];

/** Runs `apply` against a fake page and returns what it did to it. */
function appliedTheme(
  apply: () => void,
  stored: string | null | Error,
  deviceIsDark: boolean,
) {
  const page = { dark: false, colorScheme: "", themeColor: "" };
  const meta = {
    set content(value: string) {
      page.themeColor = value;
    },
    setAttribute(_name: string, value: string) {
      page.themeColor = value;
    },
  };
  const matchMedia = () => ({
    matches: deviceIsDark,
    addEventListener: () => {},
  });
  vi.stubGlobal("matchMedia", matchMedia);
  vi.stubGlobal("window", { matchMedia, addEventListener: () => {} });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (stored instanceof Error) throw stored;
      return key === THEME_STORAGE_KEY ? stored : null;
    },
  });
  vi.stubGlobal("document", {
    documentElement: {
      classList: {
        toggle: (_name: string, on: boolean) => (page.dark = on),
      },
      style: {
        set colorScheme(value: string) {
          page.colorScheme = value;
        },
      },
    },
    querySelector: () => meta,
  });
  apply();
  return page;
}

afterEach(() => vi.unstubAllGlobals());

describe("theme", () => {
  it("treats missing or unknown stored values as system", () => {
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    for (const value of [null, "", "system", "blue", '{"theme":"dark"}']) {
      expect(parseThemePreference(value)).toBe("system");
    }
  });

  it("follows the device only when set to system", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  const light = { dark: false, colorScheme: "light", themeColor: "#ffffff" };
  const dark = { dark: true, colorScheme: "dark", themeColor: "#101828" };
  it.each([
    [null, false, light],
    [null, true, dark],
    ["light", true, light],
    ["dark", false, dark],
    ["nonsense", true, dark],
    ["nonsense", false, light],
    [new Error("storage blocked"), true, dark],
    [new Error("storage blocked"), false, light],
  ])(
    "index.html and the app agree (stored %s, device dark %s)",
    (stored, deviceIsDark, expected) => {
      const inline = new Function(inlineScript) as () => void;
      expect(appliedTheme(inline, stored, deviceIsDark)).toEqual(expected);
      expect(appliedTheme(initTheme, stored, deviceIsDark)).toEqual(expected);
    },
  );
});
