import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

type Theme = "light" | "dark";
type ThemePreference = Theme | "system";

const STORAGE_KEY = "aria_theme";

type ThemeContextValue = {
  /** The actual class currently applied to <html>. */
  theme: Theme;
  /** What the user picked (may be "system"). */
  preference: ThemePreference;
  /** Set preference; persists to localStorage. */
  setPreference: (next: ThemePreference) => void;
  /** Quick toggle that resolves system → opposite. */
  toggle: () => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readSystem(): Theme {
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function readStoredPreference(): ThemePreference {
  if (typeof window === "undefined") return "system";
  const v = window.localStorage.getItem(STORAGE_KEY);
  return v === "dark" || v === "light" ? v : "system";
}

function applyClass(theme: Theme) {
  const root = document.documentElement;
  if (theme === "dark") root.classList.add("dark");
  else root.classList.remove("dark");
  // Update theme-color meta on the fly so the iOS status bar matches.
  const lightMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][media*="light"]');
  const darkMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][media*="dark"]');
  if (lightMeta) lightMeta.setAttribute("content", theme === "light" ? "#F8F4EC" : "#0F0D0B");
  if (darkMeta) darkMeta.setAttribute("content", theme === "dark" ? "#0F0D0B" : "#F8F4EC");
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readStoredPreference());
  const [systemTheme, setSystemTheme] = useState<Theme>(() => readSystem());

  // Watch the OS-level preference so users who are on "system" still flip when their OS does.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? "dark" : "light");
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  const theme: Theme = preference === "system" ? systemTheme : preference;

  // Sync class + meta whenever the resolved theme changes.
  useEffect(() => {
    applyClass(theme);
  }, [theme]);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    try {
      if (next === "system") window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, next);
    } catch { /* ignore quota errors */ }
  }, []);

  const toggle = useCallback(() => {
    setPreference(theme === "dark" ? "light" : "dark");
  }, [theme, setPreference]);

  const value = useMemo<ThemeContextValue>(() => ({ theme, preference, setPreference, toggle }), [theme, preference, setPreference, toggle]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within <ThemeProvider>");
  return ctx;
}
