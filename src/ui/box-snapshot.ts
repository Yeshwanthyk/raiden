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

export const snapshotQueue = (
  publish: (detail: BoxSnapshotDetail) => void,
  schedule: (run: () => void, wait: number) => number,
  cancel: (handle: number) => void,
  now: () => number = Date.now,
  interval = 1500,
) => {
  let queued: BoxSnapshotDetail | null = null;

  let handle: number | null = null;

  let publishedAt: number | null = null;

  const flush = () => {
    if (handle !== null) {
      cancel(handle);
      handle = null;
    }

    const detail = queued;

    queued = null;

    if (detail !== null) {
      publishedAt = now();
      publish(detail);
    }
  };

  const push = (detail: BoxSnapshotDetail) => {
    const wait = publishedAt === null ? 0 : interval - (now() - publishedAt);

    if (wait <= 0) {
      if (handle !== null) {
        cancel(handle);
        handle = null;
      }

      publishedAt = now();
      publish(detail);

      return;
    }

    queued = detail;

    if (handle === null) {
      handle = schedule(flush, wait);
    }
  };

  const close = () => {
    if (handle !== null) {
      cancel(handle);
      handle = null;
    }

    queued = null;
  };

  return { push, flush, close } satisfies SnapshotQueue;
};

export type SnapshotQueue = {
  push: (detail: BoxSnapshotDetail) => void;
  flush: () => void;
  close: () => void;
};

export const useBoxSnapshots = (
  boxId: string,
  app: BoxApp,
  frameRef: RefObject<HTMLIFrameElement | null>,
) => {
  const origin = originOf(app.state === "ready" ? app.url : undefined);

  const sent = useRef({ key: "", at: 0 });

  useEffect(() => {
    if (origin === undefined) {
      return;
    }

    const queue = snapshotQueue(
      (detail) => {
        window.dispatchEvent(new CustomEvent<BoxSnapshotDetail>(SNAPSHOT_EVENT, { detail }));
      },
      (run, wait) => window.setTimeout(run, wait),
      (handle) => window.clearTimeout(handle),
    );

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
      queue.push(detail);
    };

    window.addEventListener("message", onMessage);

    return () => {
      window.removeEventListener("message", onMessage);
      queue.flush();
      queue.close();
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
