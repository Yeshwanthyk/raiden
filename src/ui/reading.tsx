import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";

const KEY = "raiden:reading";
const listeners = new Set<() => void>();

const anchors = new Map<string, string>();

const read = () => {
  try {
    return localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
};

let enabled = read();

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const useReading = () => {
  const on = useSyncExternalStore(
    subscribe,
    () => enabled,
    () => false,
  );

  return {
    on,
    set: (next: boolean) => {
      enabled = next;

      try {
        localStorage.setItem(KEY, String(next));
      } catch {
        enabled = next;
      }

      for (const listener of listeners) {
        listener();
      }
    },
  };
};

export const readingIndex = (at: number, direction: number, length: number) =>
  Math.max(0, Math.min(length - 1, at + direction));

export const wrapIndex = (at: number, direction: number, length: number) => {
  if (length <= 0) {
    return -1;
  }

  if (at < 0) {
    return direction < 0 ? length - 1 : 0;
  }

  return (((at + direction) % length) + length) % length;
};

export const quoteReading = (quote: string, note: string) =>
  `${quote
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n\n${note.trim()}`;

const readingParts = (text: string) => {
  if (!text.includes("> ")) {
    return [];
  }

  const paragraphs = text.split("\n\n");
  const parts: Array<{ quote: string | undefined; text: string }> = [];
  let quote: string | undefined;
  let fence: string | undefined;
  let start = 0;

  for (const [index, paragraph] of paragraphs.entries()) {
    if (
      fence === undefined &&
      paragraph.startsWith("> ") &&
      paragraph.split("\n").every((line) => line.startsWith("> ")) &&
      paragraphs[index + 1]?.trim() &&
      (index === 0 || index > start)
    ) {
      if (index > 0) {
        parts.push({ quote, text: paragraphs.slice(start, index).join("\n\n") });
      }

      quote = paragraph.replaceAll(/^> /gmu, "");
      start = index + 1;
      continue;
    }

    for (const [, mark, rest] of paragraph.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gmu)) {
      if (fence === undefined) {
        fence = mark;
      } else if (mark?.startsWith(fence) && !rest?.trim()) {
        fence = undefined;
      }
    }
  }

  if (quote !== undefined) {
    parts.push({ quote, text: paragraphs.slice(start).join("\n\n") });
  }

  return parts;
};

export const UserMessage = ({ text, id }: { text: string; id: number }) => {
  const parts = readingParts(text);
  const annotated = parts.length > 0;

  return (
    <div
      className="user-message"
      data-reading-line={id}
      data-reading-text={annotated ? text : undefined}
    >
      {annotated
        ? parts.map((part, index) => (
            <div key={index} className="reading-reply">
              {part.quote === undefined ? null : (
                <blockquote className="reading-quote">{part.quote}</blockquote>
              )}
              {part.text}
            </div>
          ))
        : text}
    </div>
  );
};

const ReadingNote = ({
  quote,
  onAdd,
  onClose,
}: {
  quote: string;
  onAdd: (text: string) => void;
  onClose: () => void;
}) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState("");
  const apple = /Mac|iPhone|iPad/u.test(navigator.userAgent);

  useLayoutEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, []);

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  return (
    <dialog ref={dialog} className="reading-note" aria-label="Annotate passage" onCancel={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();

          if (note.trim()) {
            onAdd(quoteReading(quote, note));
            close();
          }
        }}
      >
        <blockquote className="reading-quote" id="reading-passage" data-scroll="">
          {quote}
        </blockquote>
        <textarea
          aria-label="Annotation"
          aria-describedby="reading-passage"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          placeholder="Write a note…"
          rows={2}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (
              !event.nativeEvent.isComposing &&
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey)
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="reading-actions">
          <button className="button pressable" type="button" onClick={close}>
            Cancel <kbd aria-hidden="true">Esc</kbd>
          </button>
          <button
            className="button pressable"
            data-primary=""
            type="submit"
            disabled={!note.trim()}
          >
            Add to draft <kbd aria-hidden="true">{apple ? "⌘" : "Ctrl"} ↵</kbd>
          </button>
        </div>
      </form>
    </dialog>
  );
};

export const settleNotice = (settled: boolean | undefined) =>
  settled === true ? "Unsettled" : "Settled";

const passage = (element: HTMLElement) => element.dataset.readingHistory === undefined;

const STOPS =
  "button[data-reading-history]:not(:disabled), .answer p, .answer h1, .answer h2, .answer h3, .answer h4, .answer li, .answer pre, .answer table, .answer figure, .user-message, .worklog > .tool > .tool-row:not(:disabled), .worklog > .tool:has(> .tool-row:disabled)";

export const Reading = ({
  host,
  composer,
  session,
  captains,
  captain,
  settled,
  onCaptain,
  onSettle,
  onAdd,
  onRead,
  onInsert,
}: {
  host: RefObject<HTMLElement | null>;
  composer: RefObject<HTMLTextAreaElement | null>;
  session: string;
  captains: ReadonlyArray<string>;
  captain: string;
  settled?: boolean;
  onCaptain: (id: string) => void;
  onSettle?: (() => void) | undefined;
  onAdd: (text: string) => void;
  onRead: () => void;
  onInsert: () => void;
}) => {
  const { on } = useReading();
  const selected = useRef<HTMLElement | null>(null);
  const order = useRef<ReadonlyArray<string>>(captains);
  useEffect(() => {
    order.current = captains;
  }, [captains]);
  const [quote, setQuote] = useState<string>();
  const [hint, setHint] = useState(0);
  const [notice, setNotice] = useState<string>();

  useEffect(() => {
    if (hint === 0) {
      return;
    }

    const timer = setTimeout(() => setHint(0), 4000);

    return () => clearTimeout(timer);
  }, [hint]);

  useEffect(() => {
    if (notice === undefined) {
      return;
    }

    const timer = setTimeout(() => setNotice(undefined), 2000);

    return () => clearTimeout(timer);
  }, [notice]);
  const returnToStop = () => selected.current?.focus({ preventScroll: true });

  useEffect(() => {
    selected.current?.removeAttribute("data-reading");
    selected.current = null;
  }, [session, on]);

  useEffect(() => {
    const root = host.current;

    if (!on || root === null) {
      return;
    }

    let dirty = true;
    let stops: Array<HTMLElement> = [];
    let indices = new Map<HTMLElement, number>();
    let keys = new Map<HTMLElement, string>();

    const observer = new MutationObserver(() => {
      dirty = true;
    });

    observer.observe(root.querySelector(".thread") ?? root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });

    const focus = (element: HTMLElement | undefined, scroll = true) => {
      if (element === undefined) {
        return;
      }

      selected.current?.removeAttribute("data-reading");
      selected.current = element;
      element.dataset.reading = "true";

      if (!element.matches("button[data-reading-history]")) {
        element.tabIndex = -1;
      }

      const key = keys.get(element);

      if (key !== undefined) {
        anchors.delete(session);
        anchors.set(session, key);
        const oldest = anchors.keys().next().value;

        if (anchors.size > 6 && oldest !== undefined) {
          anchors.delete(oldest);
        }
      }

      onRead();
      element.focus({ preventScroll: true });

      if (scroll) {
        element.scrollIntoView({ block: "nearest", behavior: "instant" });
      }
    };

    const refresh = () => {
      if (dirty) {
        stops = [...root.querySelectorAll<HTMLElement>(STOPS)].filter(
          (element) =>
            element.getClientRects().length > 0 &&
            (element.closest("pre, table, figure, li") === element ||
              element.closest("pre, table, figure, li") === null),
        );
        indices = new Map(stops.map((element, index) => [element, index]));
        const counts = new Map<string, number>();
        keys = new Map(
          stops.map((element, index) => {
            const line =
              element.dataset.readingHistory ??
              element.closest<HTMLElement>("[data-reading-line]")?.dataset.readingLine ??
              `mounted-${index}`;

            const paragraph = counts.get(line) ?? 0;
            counts.set(line, paragraph + 1);

            return [element, `${line}:${paragraph}`];
          }),
        );
        dirty = false;
      }
    };

    const keydown = (event: globalThis.KeyboardEvent) => {
      const target = document.activeElement;

      if (
        !target ||
        !("closest" in target) ||
        !("focus" in target) ||
        (!root.contains(target) && target !== document.body) ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.defaultPrevented
      ) {
        return;
      }

      const dialog =
        target.closest('[role="dialog"], [role="menu"], dialog') ??
        (event.target === target
          ? null
          : [...root.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], dialog')].find(
              (element) => event.composedPath().includes(element),
            )) ??
        null;

      const crew = dialog?.matches(".crew-menu") === true;

      if (dialog !== null && !crew) {
        return;
      }

      const editing =
        target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
        ) !== null;

      if (editing && (event.key !== "Escape" || target !== composer.current)) {
        return;
      }

      if (quote !== undefined) {
        return;
      }

      if (crew) {
        const links = [...dialog.querySelectorAll<HTMLAnchorElement>("a[href]")];

        if (event.key === "j" || event.key === "k") {
          event.preventDefault();
          links[
            readingIndex(
              links.findIndex((link) => link.isSameNode(target)),
              event.key === "j" ? 1 : -1,
              links.length,
            )
          ]?.focus();
        } else if (event.key === "l" || event.key === "Enter") {
          event.preventDefault();
          links.find((link) => link.isSameNode(target))?.click();
        } else if (event.key === "h" || event.key === "Escape") {
          event.preventDefault();
          root.querySelector<HTMLButtonElement>('button[aria-label="Crew"]')?.click();
          returnToStop();
        }

        return;
      }

      if (event.key === "?") {
        event.preventDefault();
        setHint((value) => value + 1);

        return;
      }

      if (event.key === "Escape" && target !== composer.current) {
        const previous = selected.current;

        if (previous === null) {
          return;
        }

        event.preventDefault();
        previous.removeAttribute("data-reading");
        selected.current = null;

        if (previous === document.activeElement) {
          previous.blur();
        }

        onInsert();
        setHint(0);

        return;
      }

      const historyButton = target.closest<HTMLButtonElement>("button[data-reading-history]");

      if (event.key === "Enter" && historyButton !== null) {
        event.preventDefault();

        if (!event.repeat && !historyButton.disabled) {
          refresh();
          const at = stops.indexOf(historyButton);

          if (at >= 0) {
            focus(stops.slice(at + 1).find(passage) ?? stops.slice(0, at).findLast(passage), false);
          }

          historyButton.click();
        }

        return;
      }

      if (event.key === "j" || event.key === "k" || event.key === "Escape") {
        event.preventDefault();

        refresh();

        const remembered =
          selected.current === null
            ? stops.find((element) => keys.get(element) === anchors.get(session))
            : undefined;

        const active = selected.current ?? remembered;
        const at = active === undefined || active === null ? -1 : (indices.get(active) ?? -1);
        focus(
          stops[
            at < 0
              ? event.key === "k"
                ? stops.length - 1
                : 0
              : readingIndex(
                  at,
                  Number(event.key === "j") - Number(event.key === "k"),
                  stops.length,
                )
          ],
        );
      } else if (event.key === "i") {
        event.preventDefault();
        onInsert();
        composer.current?.focus();
      } else if (event.key === "c" && selected.current?.isConnected === true) {
        event.preventDefault();
        setQuote(selected.current.dataset.readingText ?? selected.current.innerText);
      } else if (event.key === "l" || event.key === "h") {
        event.preventDefault();
        const button = root.querySelector<HTMLButtonElement>('button[aria-label="Crew"]');
        button?.focus();

        if (button?.getAttribute("aria-expanded") !== "true") {
          button?.click();
        }

        requestAnimationFrame(() =>
          root.querySelector<HTMLAnchorElement>(".crew-menu a[href]")?.focus(),
        );
      } else if (!event.repeat && event.key === "s" && onSettle !== undefined) {
        event.preventDefault();
        setNotice(settleNotice(settled));
        onSettle();
      } else if (!event.repeat && ["J", "K"].includes(event.key)) {
        event.preventDefault();
        const ids = order.current;

        const id = ids[wrapIndex(ids.indexOf(captain), event.key === "J" ? 1 : -1, ids.length)];

        if (id !== undefined && id !== captain) {
          onCaptain(id);
        }
      }
    };

    document.addEventListener("keydown", keydown);

    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", keydown);
    };
  }, [on, host, composer, quote, captain, settled, onCaptain, onSettle, onRead, onInsert, session]);

  return on ? (
    <>
      {hint === 0 && notice === undefined ? null : (
        <div className="reading-help" role="status" aria-label="Reading shortcuts">
          {notice ??
            "j/k move · Enter show/load history · Esc stop · i compose · c annotate · s settle · l Crew · J/K Captains · gd Desk · gh Home"}
        </div>
      )}
      {quote === undefined ? null : (
        <ReadingNote
          quote={quote}
          onAdd={onAdd}
          onClose={() => {
            setQuote(undefined);
            returnToStop();
          }}
        />
      )}
    </>
  ) : null;
};
