import { Option } from "effect";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Origin } from "../protocol/client.ts";
import { decodeListFrame, deskView, listSessions, listUrl } from "../protocol/client.ts";
import type { DeskView } from "../protocol/desk.ts";
import { ListFrame } from "../protocol/home.ts";
import { fold, foldBoxes, merge, mergeBox } from "../protocol/list.ts";
import type { Boxes, Rows } from "../protocol/list.ts";
import { keepOpen } from "./live.ts";
import type { Connection } from "./live.ts";

export const PAGE = {
  base: typeof window === "undefined" ? "" : window.location.origin,
  headers: {},
} satisfies Origin;

export type Sessions = {
  readonly rows: Rows;
  readonly boxes: Boxes;
  readonly projects: ReadonlyArray<string>;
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
      let pending: Array<ListFrame> | undefined = [];

      socket.addEventListener("message", (event) => {
        const frame = decodeListFrame(event.data);

        if (Option.isNone(frame)) {
          return;
        }

        if (pending === undefined) {
          update((sessions) => ({
            ...sessions,
            rows: fold(sessions.rows, frame.value),
            boxes: foldBoxes(sessions.boxes, frame.value),
            desk: ListFrame.guards.desk(frame.value) ? sessions.desk + 1 : sessions.desk,
          }));
        } else {
          pending.push(frame.value);
        }
      });

      socket.addEventListener("open", () => {
        listSessions(PAGE).then(
          (listing) => {
            const buffered = pending ?? [];

            pending = undefined;
            update((sessions) => ({
              ...sessions,
              projects: listing.projects,
              loaded: true,
              desk: sessions.desk + 1,
              rows: buffered.reduce(fold, listing.sessions.reduce(merge, EMPTY.rows)),
              boxes: buffered.reduce(
                foldBoxes,
                (listing.boxes ?? []).reduce(mergeBox, EMPTY.boxes),
              ),
            }));
          },
          () => socket.close(4000, "The session list failed to load."),
        );
      });
    },
    (connection) => update((sessions) => ({ ...sessions, connection })),
  );

export const SessionsContext = createContext(EMPTY);

export const SessionsProvider = ({ children }: { children: ReactNode }) => {
  const [sessions, setSessions] = useState(EMPTY);

  useEffect(() => openList(setSessions), []);

  return <SessionsContext value={sessions}>{children}</SessionsContext>;
};

export const useSessions = () => useContext(SessionsContext);

const EMPTY_DESK: DeskView = { briefs: [], tracks: [], events: [] };

export const useDeskView = (seq: number) => {
  const [view, setView] = useState(EMPTY_DESK);

  const [error, setError] = useState<string>();

  const [revision, setRevision] = useState(0);

  const dismissed = useCallback((id: string) => {
    setView((current) => ({
      ...current,
      briefs: current.briefs.filter((brief) => brief.id !== id),
      tracks: current.tracks.filter((track) => track.id !== id),
    }));
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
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

  return { view, error, dismissed, loading: view === EMPTY_DESK && error === undefined };
};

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
