import { useEffect, useRef, useState } from "react";
import { usePresence } from "./motion.tsx";

export const usePopover = () => {
  const [open, setOpen] = useState(false);

  const { mounted, state } = usePresence(open);

  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current !== null && !event.composedPath().includes(rootRef.current)) {
        setOpen(false);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return {
    open,
    setOpen,
    rootRef,
    mounted,
    menu: { "data-state": state, inert: state === "closing" },
  };
};
