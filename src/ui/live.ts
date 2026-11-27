import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ConversationTranscript } from "@earendil-works/pi-durable";
import type { TranscriptItem, TranscriptView } from "@earendil-works/pi-durable";
import { Option } from "effect";
import { useEffect, useMemo, useState } from "react";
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
) =>
  keepOpen(
    liveUrl(endpoint),
    (socket) => {
      let held: Held | undefined;

      socket.addEventListener("message", (event) => {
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

export const useLive = (endpoint: Endpoint) => {
  const transcript = useMemo(() => new ConversationTranscript(historyLoader(endpoint)), [endpoint]);

  const [view, setView] = useState<View>();

  const [history, setHistory] = useState<TranscriptView>();

  const [connection, setConnection] = useState<Connection>("connecting");

  useEffect(
    () =>
      openLive(
        endpoint,
        (next) => {
          setView(next);
          setHistory(
            Option.getOrUndefined(
              Option.map(historyWindow(next), (window) => transcript.merge(window)),
            ),
          );
        },
        setConnection,
      ),
    [endpoint, transcript],
  );

  const loadHistory = async (gap?: HistoryGap) => {
    const next = await (gap === undefined
      ? transcript.loadEarlier(BACKGROUND_CONTEXT)
      : transcript.fillGap(gap, BACKGROUND_CONTEXT));

    setHistory(next);
  };

  return { view, history, loadHistory, connection };
};
