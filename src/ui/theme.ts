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

    if (raw === "light" || raw === "dark" || raw === "system") {
      return raw satisfies Appearance;
    }
  } catch {
    return "system" as const;
  }

  return "system" as const;
};

const resolve = (appearance: Appearance) => {
  if (appearance === "light" || appearance === "dark") {
    return appearance satisfies ResolvedTheme;
  }

  return (media?.matches === true ? "dark" : "light") satisfies ResolvedTheme;
};

const apply = (appearance: Appearance) => {
  if (typeof document === "undefined") {
    return;
  }

  const theme = resolve(appearance);

  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "dark" ? "#161615" : "#fbfbfa");
};

let current: Appearance = readAppearance();

apply(current);

media?.addEventListener("change", () => {
  if (current === "system") {
    apply(current);

    for (const listener of listeners) {
      listener();
    }
  }
});

export const setAppearance = (next: Appearance) => {
  current = next;
  apply(next);

  try {
    localStorage.setItem(KEY, next);
  } catch {
    return;
  }

  for (const listener of listeners) {
    listener();
  }
};

export const toggleTheme = () => {
  setAppearance(resolve(current) === "dark" ? "light" : "dark");
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const useTheme = () => {
  const appearance = useSyncExternalStore(
    subscribe,
    () => current,
    () => "system" as const,
  );

  return {
    appearance,
    resolved: resolve(appearance),
    setAppearance,
    toggleTheme,
  };
};
