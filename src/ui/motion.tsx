import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { retainOrder } from "../protocol/list.ts";
import { flushSync } from "react-dom";

const LEAVE = 140;

const FOLD = 220;

export const GLIDE = { duration: 240, easing: "cubic-bezier(0.23, 1, 0.32, 1)" } as const;

export const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const usePresence = (shown: boolean, lasts = LEAVE) => {
  const [lingering, setLingering] = useState(shown);

  if (shown && !lingering) {
    setLingering(true);
  }

  useEffect(() => {
    if (shown || !lingering) {
      return;
    }

    const timer = setTimeout(() => setLingering(false), still() ? 0 : lasts);

    return () => clearTimeout(timer);
  }, [shown, lingering, lasts]);

  return {
    mounted: shown || lingering,
    state: shown ? ("open" as const) : ("closing" as const),
  };
};

export const useRevisions = (value: string | number | boolean) => {
  const [last, setLast] = useState(value);

  const [count, setCount] = useState(0);

  if (last !== value) {
    setLast(value);
    setCount((revisions) => revisions + 1);
  }

  return count;
};

export const Tick = ({ value }: { value: number }) => {
  const revisions = useRevisions(value);

  return (
    <span key={revisions} className="tick tabular" data-ticked={revisions > 0 || undefined}>
      {value}
    </span>
  );
};

export const Reveal = ({ open, children }: { open: boolean; children: ReactNode }) => {
  const { mounted, state } = usePresence(open, FOLD);

  const [kept, setKept] = useState(children);

  const [moved, setMoved] = useState(!open);

  if (open && kept !== children) {
    setKept(children);
  }

  if (!open && !moved) {
    setMoved(true);
  }

  return mounted ? (
    <div
      className="reveal"
      data-state={state}
      data-entering={moved || undefined}
      inert={state === "closing"}
    >
      <div className="reveal-inner">{open ? children : kept}</div>
    </div>
  ) : null;
};

export const glide = (type: string, update: () => void) => {
  if (
    still() ||
    !("startViewTransition" in document) ||
    !CSS.supports("selector(:active-view-transition-type(a))")
  ) {
    update();

    return;
  }

  document.startViewTransition({ update: () => flushSync(update), types: [type] });
};

export const useStableOrder = <T,>(
  items: ReadonlyArray<T>,
  key: (item: T) => string,
  insert: "first" | "last" = "first",
) => {
  const [previous, setPrevious] = useState<ReadonlyMap<string, number>>(new Map());
  const ordered = retainOrder(items, previous, key, insert);

  if (
    ordered.length !== previous.size ||
    ordered.some((item, i) => previous.get(key(item)) !== i)
  ) {
    setPrevious(new Map(ordered.map((item, i) => [key(item), i])));
  }

  return ordered;
};

let handed = false;

export const watchHandoff = () =>
  window.addEventListener("popstate", (event) => {
    handed = event.hasUAVisualTransition;
  });

type Place = { readonly pathname: string };

const isChat = (place: Place) => place.pathname.startsWith("/s/");

const travelOf = (from: Place, to: Place) => {
  if (from.pathname === "/") {
    return "push";
  }

  if (to.pathname === "/") {
    return "pop";
  }

  return isChat(from) || isChat(to) ? "swap" : "fade";
};

export const pageTravel = ({
  fromLocation,
  toLocation,
}: {
  fromLocation?: Place | undefined;
  toLocation: Place;
}) => {
  const uaMoved = handed;

  handed = false;

  return uaMoved ||
    fromLocation === undefined ||
    fromLocation.pathname === toLocation.pathname ||
    (isChat(fromLocation) && isChat(toLocation)) ||
    still()
    ? false
    : [travelOf(fromLocation, toLocation)];
};
