import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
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

type Placed = { readonly index: number; readonly top: number };

const BRANCH = ".session-branch";

const placesOf = (list: HTMLElement) => {
  const places = new Map<Element, Placed>();

  for (const element of list.querySelectorAll<HTMLElement>(BRANCH)) {
    const owner = element.parentElement;

    const siblings = owner === null ? [] : [...owner.children];

    places.set(element, { index: siblings.indexOf(element), top: element.offsetTop });
  }

  return places;
};

export const useReorder = <Value,>(value: Value) => {
  const list = useRef<HTMLElement>(null);

  const places = useRef(new Map<Element, Placed>());

  useLayoutEffect(() => {
    const element = list.current;

    if (element === null) {
      return;
    }

    const next = element.offsetParent === null ? new Map<Element, Placed>() : placesOf(element);

    if (!still()) {
      for (const [branch, place] of next) {
        const before = places.current.get(branch);

        if (before !== undefined && before.index !== place.index && before.top !== place.top) {
          branch.animate(
            [{ transform: `translateY(${before.top - place.top}px)` }, { transform: "none" }],
            GLIDE,
          );
        }
      }
    }

    places.current = next;
  }, [value]);

  return list;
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
