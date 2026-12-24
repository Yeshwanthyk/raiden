import { useSyncExternalStore } from "react";

export type Appearance = "system" | "light" | "dark";

export type ResolvedTheme = "light" | "dark";

const KEY = "raiden:theme";

const listeners = new Set<() => void>();

const media =
  typeof window === "undefined" ? undefined : window.matchMedia("(prefers-color-scheme: dark)");

const readAppearance = () => {
  try {
    const raw = localStorage.getItem(KEY);

    return (raw === "light" || raw === "dark" ? raw : "system") satisfies Appearance;
  } catch {
    return "system" as const;
  }
};

const system = { appearance: "system", resolved: "light" } as const;

type Theme = { readonly appearance: Appearance; readonly resolved: ResolvedTheme };

let current: Theme = system;

const apply = (appearance: Appearance) => {
  const resolved =
    appearance === "system" ? (media?.matches === true ? "dark" : "light") : appearance;

  current = { appearance, resolved };

  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", resolved === "dark" ? "#161615" : "#fbfbfa");
  }

  for (const listener of listeners) {
    listener();
  }
};

apply(readAppearance());

media?.addEventListener("change", () => {
  if (current.appearance === "system") {
    apply("system");
  }
});

export const setAppearance = (next: Appearance) => {
  apply(next);

  try {
    localStorage.setItem(KEY, next);
  } catch {
    return;
  }
};

export const toggleTheme = () => {
  setAppearance(current.resolved === "dark" ? "light" : "dark");
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const useTheme = () => ({
  ...useSyncExternalStore(
    subscribe,
    () => current,
    () => system,
  ),
  setAppearance,
  toggleTheme,
});
