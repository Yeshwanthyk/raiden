import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { Origin } from "../protocol/client.ts";
import { deskView, followList, listUrl, snoozeDesk } from "../protocol/client.ts";
import type { DeskView } from "../protocol/desk.ts";
import type { SessionList } from "../protocol/list.ts";
import { keepOpen } from "./live.ts";
import type { Connection } from "./live.ts";
import {
  noteNetworkTrouble,
  readSidebarCache,
  saveSidebarCache,
  sidebarBoxes,
  sidebarRows,
  useReach,
} from "./offline.ts";

export const PAGE = {
  base: typeof window === "undefined" ? "" : window.location.origin,
  headers: {},
} satisfies Origin;

export type Sessions = SessionList & {
  readonly loaded: boolean;
  readonly connection: Connection;
  readonly desk: number;
};

const EMPTY: Sessions = {
  rows: new Map(),
  boxes: new Map(),
  projects: [],
  loaded: false,
  connection: "connecting",
  desk: 0,
};

const openList = (update: (change: (sessions: Sessions) => Sessions) => void) =>
  keepOpen(
    listUrl(PAGE),
    (socket) => {
      void followList(
        PAGE,
        socket,
        (list, refreshDesk) => {
          update((sessions) => ({
            ...sessions,
            ...list,
            loaded: true,
            desk: refreshDesk ? sessions.desk + 1 : sessions.desk,
          }));
        },
        () => window.dispatchEvent(new Event("raiden-mcp")),
      ).catch(() => socket.close(4000, "The session list failed to load."));
    },
    (connection) => {
      update((sessions) => ({ ...sessions, connection }));

      if (connection === "reconnecting") {
        noteNetworkTrouble(PAGE);
      }
    },
  );

export const SessionsContext = createContext(EMPTY);

export const SessionsProvider = ({ children }: { children: ReactNode }) => {
  const [sessions, setSessions] = useState(EMPTY);

  const reach = useReach();

  useEffect(() => openList(setSessions), []);

  useEffect(() => {
    if (!sessions.loaded || reach.kind !== "online") {
      return;
    }

    const timer = setTimeout(() => {
      void saveSidebarCache({
        rows: [...sessions.rows.values()],
        boxes: [...sessions.boxes.values()],
        projects: sessions.projects,
      });
    }, 500);

    return () => clearTimeout(timer);
  }, [reach.kind, sessions.loaded, sessions.rows, sessions.boxes, sessions.projects]);

  useEffect(() => {
    if (sessions.loaded || reach.kind === "online" || reach.kind === "denied") {
      return;
    }

    let live = true;

    void readSidebarCache().then((cache) => {
      if (!live || cache === undefined) {
        return;
      }

      const rows = sidebarRows(cache);
      const boxes = sidebarBoxes(cache);

      if (rows.length === 0 && boxes.length === 0) {
        return;
      }

      setSessions((current) =>
        current.loaded
          ? current
          : {
              ...current,
              rows: new Map(rows.map((row) => [row.id, row])),
              boxes: new Map(boxes.map((box) => [box.id, box])),
              projects: cache.projects,
              loaded: true,
            },
      );
    });

    return () => {
      live = false;
    };
  }, [reach.kind, sessions.loaded]);

  return <SessionsContext value={sessions}>{children}</SessionsContext>;
};

export const useSessions = () => useContext(SessionsContext);

const EMPTY_DESK: DeskView = { briefs: [], tracks: [], events: [] };

export const SNOOZE_DURATIONS = [
  { hours: 1, label: "In an hour" },
  { hours: 4, label: "In four hours" },
  { hours: 24, label: "Tomorrow" },
  { hours: 72, label: "In three days" },
] as const;

export const resurfacedFirst = <T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  resurfaced: ReadonlyArray<string> | undefined,
) => {
  if (!resurfaced?.length) {
    return items;
  }

  const rank = new Map(resurfaced.map((id, index) => [id, index]));

  return items.toSorted((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
};

export const useDeskData = (seq: number | undefined) => {
  const [view, setView] = useState(EMPTY_DESK);

  const [error, setError] = useState<string>();

  const [revision, setRevision] = useState(0);

  const snoozed = useMemo(
    () => new Map(view.snoozed?.map(({ id, until }) => [id, until])),
    [view.snoozed],
  );

  const snooze = useCallback(async (id: string, until: number) => {
    try {
      await snoozeDesk(PAGE, id, until);
    } finally {
      setRevision((value) => value + 1);
    }
  }, []);

  const dismissed = useCallback((id: string) => {
    setView((current) => ({
      ...current,
      briefs: current.briefs.filter((brief) => brief.id !== id),
      tracks: current.tracks.filter((track) => track.id !== id),
    }));
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    if (seq === undefined) {
      return;
    }

    let current = true;

    const load = async () => {
      try {
        const next = await deskView(PAGE);

        if (current) {
          setView(next);
          setError(undefined);
        }
      } catch (error_) {
        if (current) {
          setError(String(error_));
        }
      }
    };

    void load();

    return () => {
      current = false;
    };
  }, [seq, revision]);

  return {
    view,
    error,
    dismissed,
    snoozed,
    snooze,
    loading: view === EMPTY_DESK && error === undefined,
  };
};

export const DeskContext = createContext<ReturnType<typeof useDeskData>>({
  view: EMPTY_DESK,
  loading: true,
  error: undefined,
  dismissed: () => undefined,
  snoozed: new Map(),
  snooze: () => Promise.resolve(),
});

export const useDeskView = () => useContext(DeskContext);

const SEEN = "raiden:seen:";

export const seenRev = (id: string) => {
  try {
    return Number(localStorage.getItem(`${SEEN}${id}`) ?? 0);
  } catch {
    return 0;
  }
};

export const markSeen = (id: string, rev: number) => {
  try {
    localStorage.setItem(`${SEEN}${id}`, String(rev));
  } catch {
    return;
  }
};

const SEEN_LINE = "raiden:seen-line:";

export const seenLine = (id: string) => {
  try {
    return Number(localStorage.getItem(`${SEEN_LINE}${id}`) ?? 0);
  } catch {
    return 0;
  }
};

export const markSeenLine = (id: string, line: number) => {
  try {
    localStorage.setItem(`${SEEN_LINE}${id}`, String(line));
  } catch {
    return;
  }
};
