import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript } from "@earendil-works/pi-durable";
import type { TranscriptItem, TranscriptView } from "@earendil-works/pi-durable";
import { Option, Predicate } from "effect";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Endpoint } from "../protocol/client.ts";
import { decodeFrame, historyLoader, liveUrl } from "../protocol/client.ts";
import { historyWindow } from "../protocol/conversation.ts";
import { advance } from "../protocol/live.ts";
import type { Held } from "../protocol/live.ts";
import type { View } from "../protocol/session.ts";

export type Connection = "connecting" | "open" | "reconnecting";

export type HistoryGap = Extract<TranscriptItem, { kind: "gap" }>;

const FIRST_DELAY = 1000;

const MAX_DELAY = 30_000;

export const keepOpen = (
  url: URL,
  attach: (socket: WebSocket) => void,
  onConnection: (state: Connection) => void,
) => {
  let socket: WebSocket | undefined;
  let opened = false;
  let stopped = false;
  let delay = FIRST_DELAY;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    clearTimeout(retry);

    if (stopped) {
      return;
    }

    const current = new WebSocket(url);

    socket = current;
    onConnection(opened ? "reconnecting" : "connecting");

    current.addEventListener("open", () => {
      if (stopped || socket !== current) {
        return;
      }

      opened = true;
      delay = FIRST_DELAY;
      onConnection("open");
    });

    attach(current);

    current.addEventListener("close", () => {
      if (socket !== current || stopped) {
        return;
      }

      socket = undefined;
      onConnection("reconnecting");
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    });
  };

  const reconnect = () => {
    if (socket === undefined) {
      connect();
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === "visible") {
      reconnect();
    }
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", reconnect);
  connect();

  return () => {
    stopped = true;
    clearTimeout(retry);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", reconnect);
    socket?.close();
  };
};

const openLive = (
  endpoint: Endpoint,
  onView: (view: View) => void,
  onConnection: (state: Connection) => void,
) => {
  let active = true;

  const close = keepOpen(
    liveUrl(endpoint),
    (socket) => {
      let held: Held | undefined;
      socket.addEventListener("message", (event) => {
        if (!active || socket.readyState !== WebSocket.OPEN) {
          return;
        }

        const next = Option.flatMap(decodeFrame(event.data), (frame) => advance(held, frame));

        if (Option.isNone(next)) {
          socket.close(4000, "The live view skipped a frame.");

          return;
        }

        held = next.value;
        onView(next.value.view);
      });
    },
    onConnection,
  );

  return () => {
    active = false;
    close();
  };
};

type RetainedValue =
  | null
  | undefined
  | boolean
  | number
  | string
  | ReadonlyArray<RetainedValue>
  | { readonly [key: string]: RetainedValue };

const createRetainedSize = () => {
  const measured = new WeakMap<object, number>();
  let objects = 0;

  const size: (value: RetainedValue) => number = (value) => {
    if (Predicate.isString(value)) {
      return 2 + value.length * 6;
    }

    if (!Predicate.isObject(value)) {
      return 32;
    }

    const previous = measured.get(value);

    if (previous !== undefined) {
      return previous;
    }

    objects += 1;

    const bytes =
      2 +
      Object.entries<RetainedValue>(value).reduce(
        (sum, [key, each]) => sum + 2 + size(key) + size(each),
        0,
      );

    measured.set(value, bytes);

    return bytes;
  };

  const history = (view: TranscriptView | undefined) => {
    if (view === undefined) {
      return 0;
    }

    let items = measured.get(view.items);

    if (items === undefined) {
      objects += 1;
      items = view.items.reduce(
        (total, item) =>
          total +
          (item.kind === "entry" ? 256 + size(item.entry.kind) + size(item.entry.data) : 128),
        2,
      );
      measured.set(view.items, items);
    }

    return 128 + items + size(view.docs);
  };

  return { size, history, objects: () => objects };
};

export const createWarmViews = (limit = 6, byteLimit = 8_000_000) => {
  const entries = new Map<string, ReturnType<typeof createWarmView>>();
  const weights = new Map<string, number>();
  const retained = createRetainedSize();
  let bytes = 0;

  const trim = () => {
    for (const [name] of entries) {
      if (entries.size <= limit && bytes <= byteLimit) {
        break;
      }

      bytes -= weights.get(name) ?? 0;
      entries.delete(name);
      weights.delete(name);
    }
  };

  return {
    get: (endpoint: Endpoint) => {
      const key = `${endpoint.base}/${endpoint.session}`;

      const entry =
        entries.get(key) ??
        createWarmView(endpoint, (snapshot) => {
          if (entries.get(key) !== entry) {
            return;
          }

          const weight = retained.size(snapshot.view) + retained.history(snapshot.history);
          bytes += weight - (weights.get(key) ?? 0);
          weights.set(key, weight);
        });

      entries.delete(key);
      entries.set(key, entry);
      trim();

      return entry;
    },
    trim,
    size: () => entries.size,
    accounting: () => ({ bytes, measuredObjects: retained.objects() }),
  };
};

type ReadingPosition = { top: number; pinned: boolean };

type WarmSnapshot = { view: View | undefined; history: TranscriptView | undefined };

const createWarmView = (endpoint: Endpoint, account: (snapshot: WarmSnapshot) => void) => {
  const transcript = new ConversationTranscript(historyLoader(endpoint));
  let current: WarmSnapshot = { view: undefined, history: undefined };
  let scroll: ReadingPosition | undefined;
  let reached: number | undefined;
  const listeners = new Set<() => void>();

  const publish = (next: WarmSnapshot) => {
    current = next;
    account(next);

    for (const listener of listeners) {
      listener();
    }
  };

  return {
    snapshot: () => current,
    position: () => ({ scroll, reached }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    rememberHistory: (line: number) => {
      reached = line;
    },
    remember: (position: ReadingPosition) => {
      scroll = position;
    },
    merge: (view: View) => {
      const history = Option.getOrUndefined(
        Option.map(historyWindow(view), (window) => transcript.merge(window)),
      );

      publish({ view, history });
    },
    load: async (gap?: HistoryGap) => {
      const history = await (gap === undefined
        ? transcript.loadEarlier(BACKGROUND_CONTEXT)
        : transcript.fillGap(gap, BACKGROUND_CONTEXT));

      publish({ view: current.view, history });
    },
  };
};

const warmViews = createWarmViews();

export const subscribeOnPaint = (
  subscribe: (notify: () => void) => () => void,
  notify: () => void,
) => {
  let paint: number | undefined;

  const unsubscribe = subscribe(() => {
    paint ??= requestAnimationFrame(() => {
      paint = undefined;
      notify();
    });
  });

  return () => {
    unsubscribe();

    if (paint !== undefined) {
      cancelAnimationFrame(paint);
    }
  };
};

export const useLive = (endpoint: Endpoint) => {
  const entry = useMemo(() => warmViews.get(endpoint), [endpoint]);

  const subscribe = useMemo(
    () => (notify: () => void) => subscribeOnPaint(entry.subscribe, notify),
    [entry],
  );

  const { view, history } = useSyncExternalStore(subscribe, entry.snapshot, entry.snapshot);
  const [connection, setConnection] = useState<Connection>("connecting");
  useEffect(() => {
    const close = openLive(endpoint, entry.merge, setConnection);

    return () => {
      close();
      warmViews.trim();
    };
  }, [endpoint, entry]);

  const loadHistory = async (gap?: HistoryGap) => {
    await entry.load(gap);
    warmViews.trim();
  };

  return {
    view,
    history,
    loadHistory,
    connection,
    reading: entry.position().scroll,
    reached: entry.position().reached,
    rememberHistory: entry.rememberHistory,
    rememberReading: entry.remember,
  };
};
