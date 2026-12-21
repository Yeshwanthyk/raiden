import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";
import { boxSnapshotOf, SNAPSHOT_EVENT, SNAPSHOT_HOST } from "../protocol/box-snapshot.ts";
import type { BoxSnapshotDetail } from "../protocol/box-snapshot.ts";
import type { BoxApp } from "./box.tsx";

const originOf = (url: string | undefined) => {
  if (url === undefined) {
    return undefined;
  }

  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

export const useBoxSnapshots = (
  boxId: string,
  app: BoxApp,
  frameRef: RefObject<HTMLIFrameElement | null>,
) => {
  const origin = originOf(app.state === "ready" ? app.url : undefined);

  const sent = useRef({ key: "", at: 0 });

  const queued = useRef<BoxSnapshotDetail | null>(null);

  const timer = useRef<number | null>(null);

  const published = useRef(0);

  useEffect(() => {
    if (origin === undefined) {
      return;
    }

    const publish = (detail: BoxSnapshotDetail) => {
      window.dispatchEvent(new CustomEvent<BoxSnapshotDetail>(SNAPSHOT_EVENT, { detail }));
    };

    const flush = () => {
      timer.current = null;

      const detail = queued.current;

      queued.current = null;

      if (detail !== null) {
        published.current = Date.now();
        publish(detail);
      }
    };

    const onMessage = (event: MessageEvent) => {
      const detail = boxSnapshotOf(event, {
        id: boxId,
        origin,
        source: frameRef.current?.contentWindow ?? null,
      });

      if (detail === undefined) {
        return;
      }

      const key = `${detail.id}\u0000${detail.title}\u0000${detail.text}`;

      if (key === sent.current.key && Date.now() - sent.current.at < 3000) {
        return;
      }

      sent.current = { key, at: Date.now() };

      const wait = 1500 - (Date.now() - published.current);

      if (wait <= 0) {
        publish(detail);
        published.current = Date.now();

        return;
      }

      queued.current = detail;

      if (timer.current === null) {
        timer.current = window.setTimeout(flush, wait);
      }
    };

    window.addEventListener("message", onMessage);

    return () => {
      window.removeEventListener("message", onMessage);

      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
        queued.current = null;
      }
    };
  }, [boxId, origin, frameRef]);

  const request = useCallback(() => {
    if (origin === undefined) {
      return;
    }

    frameRef.current?.contentWindow?.postMessage(
      { source: SNAPSHOT_HOST, type: "snapshot" },
      origin,
    );
  }, [origin, frameRef]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        request();
      }
    };

    request();

    const later = window.setTimeout(request, 1000);

    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);

    return () => {
      window.clearTimeout(later);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [request]);

  return request;
};
