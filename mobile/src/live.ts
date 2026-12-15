import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript } from "@earendil-works/pi-durable";
import type { TranscriptView } from "@earendil-works/pi-durable";
import { Option, Predicate, Schema } from "effect";
import { WebSocket as NativeWebSocket } from "nitro-networking";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  decodeFrame,
  decodeListFrame,
  deskView,
  historyLoader,
  listSessions,
  listUrl,
  liveUrl,
} from "../../src/protocol/client.ts";
import type { Endpoint, Origin } from "../../src/protocol/client.ts";
import { historyTranscript, historyWindow } from "../../src/protocol/conversation.ts";
import type { DeskView } from "../../src/protocol/desk.ts";
import { ListFrame } from "../../src/protocol/home.ts";
import { fold, foldBoxes, merge, mergeBox } from "../../src/protocol/list.ts";
import type { Boxes, Rows } from "../../src/protocol/list.ts";
import { advance } from "../../src/protocol/live.ts";
import type { Held } from "../../src/protocol/live.ts";
import type { View } from "../../src/protocol/session.ts";
import {
  isUnauthorized,
  loadPreference,
  savePreference,
  subscribeForeground,
  reportFailure,
} from "./auth.ts";

export type ConnectionState = "connecting" | "open" | "reconnecting";

const FIRST_DELAY = 1000;
const MAX_DELAY = 30_000;
const TICK = 30_000;

export const useNow = () => {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK);

    return () => clearInterval(timer);
  }, []);

  return now;
};

export { ago } from "../../src/protocol/list.ts";

const SeenMap = Schema.Record(Schema.String, Schema.Number);
const seenDecode = Schema.decodeUnknownOption(Schema.fromJsonString(SeenMap));

const readSeenMap: (key: string) => Record<string, number> = (key) => {
  const raw = loadPreference(key);

  if (raw === "") {
    return {};
  }

  return Option.getOrElse(seenDecode(raw), () => ({}));
};

const seenRevCache = new Map<string, number>();
const seenLineCache = new Map<string, number>();
let seenHydrated = false;
const seenListeners = new Set<() => void>();

const hydrateSeen = () => {
  if (seenHydrated) {
    return;
  }

  seenHydrated = true;

  for (const [id, rev] of Object.entries(readSeenMap("seenRev"))) {
    seenRevCache.set(id, rev);
  }

  for (const [id, line] of Object.entries(readSeenMap("seenLine"))) {
    seenLineCache.set(id, line);
  }
};

const persistSeen = (key: string, map: Map<string, number>) => {
  const entries = [...map.entries()].slice(-300);

  savePreference(key, JSON.stringify(Object.fromEntries(entries)));
};

export const seenRev = (id: string) => {
  hydrateSeen();

  return seenRevCache.get(id) ?? -1;
};

export const markSeen = (id: string, rev: number) => {
  hydrateSeen();

  if (rev <= (seenRevCache.get(id) ?? -1)) {
    return;
  }

  seenRevCache.set(id, rev);
  persistSeen("seenRev", seenRevCache);

  for (const listener of seenListeners) {
    listener();
  }
};

export const seenLine = (id: string) => {
  hydrateSeen();

  return seenLineCache.get(id) ?? 0;
};

export const markSeenLine = (id: string, line: number) => {
  hydrateSeen();

  if (line <= (seenLineCache.get(id) ?? 0)) {
    return;
  }

  seenLineCache.set(id, line);
  persistSeen("seenLine", seenLineCache);
};

export const useSeenVersion = () => {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((n) => n + 1);

    seenListeners.add(bump);

    return () => {
      seenListeners.delete(bump);
    };
  }, []);

  return version;
};

const keepOpen = (
  url: URL,
  attach: (socket: NativeWebSocket) => void,
  onConnection: (state: ConnectionState) => void,
) => {
  let socket: NativeWebSocket | undefined;
  let opened = false;
  let stopped = false;
  let delay = FIRST_DELAY;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    if (retry !== undefined) {
      clearTimeout(retry);
      retry = undefined;
    }

    if (stopped) {
      return;
    }

    const current = new NativeWebSocket(url.toString());

    socket = current;
    onConnection(opened ? "reconnecting" : "connecting");

    current.addOnOpenedListener(() => {
      if (socket !== current || stopped) {
        return;
      }

      opened = true;
      delay = FIRST_DELAY;
      onConnection("open");
    });

    attach(current);

    current.addOnClosedListener(() => {
      if (socket !== current || stopped) {
        return;
      }

      socket = undefined;
      onConnection("reconnecting");
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    });
  };

  const unsubForeground = subscribeForeground(() => {
    if (socket === undefined && !stopped) {
      delay = FIRST_DELAY;
      connect();
    }
  });

  connect();

  return () => {
    stopped = true;
    unsubForeground();

    if (retry !== undefined) {
      clearTimeout(retry);
    }

    socket?.close();
  };
};

export type SessionsFeed = {
  readonly rows: Rows;
  readonly boxes: Boxes;
  readonly projects: ReadonlyArray<string>;
  readonly deskSeq: number;
  readonly loaded: boolean;
  readonly connection: ConnectionState;
  readonly error: string | undefined;
};

const EMPTY_FEED: SessionsFeed = {
  rows: new Map(),
  boxes: new Map(),
  projects: [],
  deskSeq: 0,
  loaded: false,
  connection: "connecting",
  error: undefined,
};

export const useSessionsFeed = (origin: Origin, onUnauthorized: () => void) => {
  const [feed, setFeed] = useState<SessionsFeed>(EMPTY_FEED);
  const [reloadSeq, setReloadSeq] = useState(0);

  const refresh = useCallback(() => {
    setReloadSeq((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;

    const loadOnce = async () => {
      try {
        const listing = await listSessions(origin);

        if (!active) {
          return;
        }

        setFeed((current) => ({
          ...current,
          projects: listing.projects,
          loaded: true,
          error: undefined,
          rows: listing.sessions.reduce(merge, new Map()),
          boxes: (listing.boxes ?? []).reduce(mergeBox, new Map()),
          deskSeq: current.deskSeq + 1,
        }));
      } catch (error) {
        if (!active) {
          return;
        }

        reportFailure(error, onUnauthorized, (message) =>
          setFeed((current) => ({ ...current, loaded: true, error: message })),
        );
      }
    };

    void loadOnce();

    const stop = keepOpen(
      listUrl(origin),
      (socket) => {
        let pending: Array<ListFrame> | undefined = [];

        socket.addOnMessageReceivedListener((data) => {
          if (!Predicate.isString(data)) {
            return;
          }

          const frame = decodeListFrame(data);

          if (Option.isNone(frame)) {
            return;
          }

          if (pending === undefined) {
            setFeed((current) => ({
              ...current,
              rows: fold(current.rows, frame.value),
              boxes: foldBoxes(current.boxes, frame.value),
              deskSeq: ListFrame.guards.desk(frame.value) ? current.deskSeq + 1 : current.deskSeq,
            }));
          } else {
            pending.push(frame.value);
          }
        });

        socket.addOnOpenedListener(() => {
          void (async () => {
            try {
              const listing = await listSessions(origin);

              if (!active) {
                return;
              }

              const buffered = pending ?? [];

              pending = undefined;
              setFeed((current) => ({
                ...current,
                projects: listing.projects,
                loaded: true,
                error: undefined,
                rows: buffered.reduce(fold, listing.sessions.reduce(merge, new Map())),
                boxes: buffered.reduce(
                  foldBoxes,
                  (listing.boxes ?? []).reduce(mergeBox, new Map()),
                ),
                deskSeq: current.deskSeq + 1,
              }));
            } catch (error) {
              if (isUnauthorized(error)) {
                onUnauthorized();

                return;
              }

              socket.close();
            }
          })();
        });
      },
      (connection) => {
        if (active) {
          setFeed((current) => ({ ...current, connection }));
        }
      },
    );

    return () => {
      active = false;
      stop();
    };
  }, [origin, onUnauthorized, reloadSeq]);

  return { ...feed, refresh };
};

export type AppSessionContextValue = SessionsFeed & {
  readonly origin: Origin;
  readonly refresh: () => void;
  readonly onUnauthorized: () => void;
  readonly onSignOut: () => void;
};

const AppSessionsContext = createContext<AppSessionContextValue | undefined>(undefined);

export const AppSessionsProvider = ({
  origin,
  onUnauthorized,
  onSignOut,
  children,
}: {
  origin: Origin;
  onUnauthorized: () => void;
  onSignOut: () => void;
  children: ReactNode;
}) => {
  const feed = useSessionsFeed(origin, onUnauthorized);

  const value = useMemo<AppSessionContextValue>(
    () => ({
      ...feed,
      origin,
      onUnauthorized,
      onSignOut,
    }),
    [feed, origin, onUnauthorized, onSignOut],
  );

  return createElement(AppSessionsContext.Provider, { value }, children);
};

export const useAppSessions = () => {
  const ctx = useContext(AppSessionsContext);

  if (ctx === undefined) {
    throw new Error("useAppSessions must be used inside AppSessionsProvider");
  }

  return ctx;
};

export const useLiveLoad = (
  read: (current: () => boolean) => Promise<void>,
  revision: number,
  onUnauthorized: () => void,
) => {
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);

  const reload = useCallback(() => {
    const request = ++latest.current;
    const current = () => request === latest.current;

    const failed = (cause: unknown) => {
      if (current()) {
        reportFailure(cause, onUnauthorized, setError);
      }
    };

    return read(current)
      .then(() => {
        if (current()) {
          setError(undefined);
        }
      }, failed)
      .finally(() => {
        if (current()) {
          setLoading(false);
        }
      });
  }, [read, onUnauthorized]);

  useEffect(() => {
    void reload();

    return () => {
      latest.current += 1;
    };
  }, [reload, revision]);

  return { error, setError, loading, reload };
};

export const useDeskView = (origin: Origin, seq: number, onUnauthorized: () => void) => {
  const [view, setView] = useState<DeskView>();

  const read = useCallback(
    async (current: () => boolean) => {
      const next = await deskView(origin);

      if (current()) {
        setView(next);
      }
    },
    [origin],
  );

  const { error, loading, reload } = useLiveLoad(read, seq, onUnauthorized);

  return {
    view,
    error,
    loading,
    reload: () => {
      void reload();
    },
  };
};

export const useSessionLive = (endpoint: Endpoint, onUnauthorized: () => void) => {
  const transcriptStore = useMemo(
    () => new ConversationTranscript(historyLoader(endpoint)),
    [endpoint],
  );

  const [view, setView] = useState<View>();
  const [history, setHistory] = useState<TranscriptView>();
  const [connection, setConnection] = useState<ConnectionState>("connecting");

  useEffect(() => {
    let active = true;

    const stop = keepOpen(
      liveUrl(endpoint),
      (socket) => {
        let held: Held | undefined;

        socket.addOnMessageReceivedListener((data) => {
          if (!Predicate.isString(data)) {
            return;
          }

          const next = Option.flatMap(decodeFrame(data), (frame) => advance(held, frame));

          if (Option.isNone(next)) {
            socket.close();

            return;
          }

          held = next.value;

          if (!active) {
            return;
          }

          setView(next.value.view);
          setHistory(
            Option.getOrUndefined(
              Option.map(historyWindow(next.value.view), (win) => transcriptStore.merge(win)),
            ),
          );
        });
      },
      (state) => {
        if (active) {
          setConnection(state);
        }
      },
    );

    return () => {
      active = false;
      stop();
    };
  }, [endpoint, transcriptStore]);

  const transcript = useMemo(
    () => (history === undefined ? undefined : Option.getOrUndefined(historyTranscript(history))),
    [history],
  );

  const loadEarlier = useCallback(async () => {
    try {
      const next = await transcriptStore.loadEarlier(BACKGROUND_CONTEXT);

      setHistory(next);
    } catch (error) {
      if (isUnauthorized(error)) {
        onUnauthorized();
      }
    }
  }, [transcriptStore, onUnauthorized]);

  return { view, history, transcript, connection, loadEarlier };
};
