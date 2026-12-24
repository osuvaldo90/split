/**
 * Light/dark theme. Follows the device unless the user picked a theme on the
 * home page. index.html applies the theme before first paint with a small
 * inline copy of these rules; keep the two in step.
 */
import { useSyncExternalStore } from "react";

export type ThemePreference = "system" | "light" | "dark";

export const THEME_STORAGE_KEY = "split_theme";

// Browser UI colours: the page container's white / gray-900
const THEME_COLORS = { light: "#ffffff", dark: "#101828" };

let preference: ThemePreference = "system";
const listeners = new Set<() => void>();

/** Turns a stored value into a preference; anything unknown means "system". */
export function parseThemePreference(value: string | null): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

export function resolveTheme(
  preference: ThemePreference,
  deviceIsDark: boolean,
): "light" | "dark" {
  if (preference !== "system") return preference;
  return deviceIsDark ? "dark" : "light";
}

function readStoredPreference(): ThemePreference {
  try {
    return parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    // localStorage can fail in private browsing mode
    return "system";
  }
}

function deviceDarkQuery(): MediaQueryList {
  return window.matchMedia("(prefers-color-scheme: dark)");
}

function applyTheme(): void {
  const theme = resolveTheme(preference, deviceDarkQuery().matches);
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", THEME_COLORS[theme]);
}

function updatePreference(next: ThemePreference): void {
  preference = next;
  applyTheme();
  listeners.forEach((listener) => listener());
}

/** Call once at startup: applies the theme and keeps it up to date. */
export function initTheme(): void {
  updatePreference(readStoredPreference());
  deviceDarkQuery().addEventListener("change", applyTheme);
  // Another tab changed the choice (key is null when storage was cleared)
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) {
      updatePreference(readStoredPreference());
    }
  });
}

/** Applies the user's choice to every page and remembers it. */
export function setThemePreference(next: ThemePreference): void {
  updatePreference(next);
  try {
    if (next === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Silently fail - the choice still applies until the page is reloaded
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, () => preference);
}
