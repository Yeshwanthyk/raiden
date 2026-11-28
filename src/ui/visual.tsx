import { Option, Schema } from "effect";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { visualSource } from "../protocol/client.ts";
import { visualDoc, VisualMessage, visualTitle } from "../protocol/visual.ts";
import type { VisualFrame } from "../protocol/visual.ts";
import { Icon, Spinner } from "./icon.tsx";
import { PAGE } from "./sessions.tsx";

const messageOf = Schema.decodeUnknownOption(VisualMessage);

const TALLEST = 4000;

const sources = new Map<string, Promise<string>>();

const sourceOf = (session: string, rev: number) => {
  const key = `${session}/${rev}`;

  const known = sources.get(key);

  if (known !== undefined) {
    return known;
  }

  const loading = visualSource(PAGE, session, rev);

  sources.set(key, loading);
  void loading.catch(() => sources.delete(key));

  return loading;
};

let renderer: Promise<string> | undefined;

const rendererOf = () => {
  renderer ??= import("../../vendor/viz/viz.js?raw").then((module) => module.default);

  return renderer;
};

type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly source: string; readonly script: string }
  | { readonly kind: "failed"; readonly error: string };

const useLoaded = (load: () => Promise<string>) => {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });

  useEffect(() => {
    let current = true;

    void (async () => {
      try {
        const [source, script] = await Promise.all([load(), rendererOf()]);

        if (current) {
          setLoaded({ kind: "ready", source, script });
        }
      } catch (error) {
        if (current) {
          setLoaded({ kind: "failed", error: String(error) });
        }
      }
    })();

    return () => {
      current = false;
    };
  }, [load]);

  return loaded;
};

const Frame = ({
  source,
  script,
  frame,
  title,
  onHeight,
  onError,
}: {
  source: string;
  script: string;
  frame: VisualFrame;
  title: string;
  onHeight: (height: number) => void;
  onError: (error: string) => void;
}) => {
  const ref = useRef<HTMLIFrameElement>(null);

  const [doc] = useState(() => visualDoc(source, script, frame));

  useEffect(() => {
    const heard = (event: MessageEvent) => {
      if (event.source === null || event.source !== ref.current?.contentWindow) {
        return;
      }

      Option.map(messageOf(event.data), (message) =>
        "height" in message
          ? onHeight(Math.min(TALLEST, Math.max(0, message.height)))
          : onError(message.error),
      );
    };

    window.addEventListener("message", heard);

    return () => window.removeEventListener("message", heard);
  }, [onHeight, onError]);

  return (
    <iframe
      ref={ref}
      className="visual-frame"
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={doc}
    />
  );
};

const Viewer = ({
  title,
  source,
  script,
  actions,
  onClose,
}: {
  title: string;
  source: string;
  script: string;
  actions: ReactNode;
  onClose: () => void;
}) => {
  const titleId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);

  const [height, setHeight] = useState(0);

  const [error, setError] = useState<string>();

  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;

    dialog?.showModal();

    return () => dialog?.close();
  }, []);

  const copy = async () => {
    await navigator.clipboard.writeText(source).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className="visual-viewer"
      aria-labelledby={titleId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        if (!event.currentTarget.open) {
          onClose();
        }
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="visual-viewer-head">
        <h2 id={titleId}>{title}</h2>
        <span className="desk-spacer" />
        <button type="button" className="button pressable" onClick={() => void copy()}>
          <Icon name={copied ? "check" : "copy"} size={13} />
          {copied ? "Copied" : "Copy source"}
        </button>
        <button
          type="button"
          className="icon-button pressable"
          aria-label="Close"
          title="Close"
          onClick={onClose}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      <div className="visual-viewer-body">
        {error === undefined ? null : <VisualError error={error} />}
        <div className="visual-viewer-frame" style={{ height: height === 0 ? undefined : height }}>
          <Frame
            source={source}
            script={script}
            frame="full"
            title={title}
            onHeight={setHeight}
            onError={setError}
          />
        </div>
      </div>
      {actions === undefined || actions === null ? null : (
        <div className="visual-viewer-actions">{actions}</div>
      )}
    </dialog>
  );
};

const VisualError = ({ error }: { error: string }) => (
  <div className="notice visual-error" data-tone="error">
    <Icon name="alert" size={14} />
    <span>The chart didn’t draw: {error}</span>
  </div>
);

export const Visual = ({
  session,
  rev,
  actions,
  compact = false,
}: {
  session: string;
  rev: number;
  actions?: ReactNode;
  compact?: boolean;
}) => {
  const load = useCallback(() => sourceOf(session, rev), [session, rev]);

  return <Chart key={`${session}/${rev}`} load={load} actions={actions} compact={compact} />;
};

export const InlineVisual = ({ source }: { source: string }) => {
  const load = useCallback(() => Promise.resolve(source), [source]);

  return <Chart key={source} load={load} compact={false} fallback={source} />;
};

const Chart = ({
  fallback,
  load,
  actions,
  compact,
}: {
  fallback?: string;
  load: () => Promise<string>;
  actions?: ReactNode;
  compact: boolean;
}) => {
  const loaded = useLoaded(load);

  const box = useRef<HTMLDivElement>(null);

  const [height, setHeight] = useState(0);

  const [error, setError] = useState<string>();

  const [clipped, setClipped] = useState(false);

  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const shown = box.current;

    setClipped(shown !== null && height > shown.clientHeight + 1);
  }, [height]);

  if (loaded.kind === "loading") {
    return (
      <div className="visual" data-state="loading">
        <Spinner size={12} />
        <span>Loading chart…</span>
      </div>
    );
  }

  if (loaded.kind === "failed" || (fallback !== undefined && error !== undefined)) {
    return (
      <div className="visual" data-state="failed">
        <VisualError error={loaded.kind === "failed" ? loaded.error : (error ?? "Invalid chart")} />
        {fallback === undefined ? null : (
          <pre>
            <code>{fallback}</code>
          </pre>
        )}
      </div>
    );
  }

  const title = visualTitle(loaded.source);

  return (
    <figure className="visual" data-clipped={clipped || undefined}>
      <figcaption className="visual-head">
        <Icon name="chart" size={12} />
        <span className="visual-title">{title}</span>
        <span className="desk-spacer" />
        <button type="button" className="visual-expand pressable" onClick={() => setOpen(true)}>
          <Icon name="expand" size={12} />
          {compact ? "Open chart" : "Expand"}
        </button>
      </figcaption>
      {error === undefined ? null : <VisualError error={error} />}
      {compact ? null : (
        <div
          ref={box}
          className="visual-box"
          style={{ height: height === 0 ? undefined : height }}
          data-measured={height > 0 || undefined}
        >
          <Frame
            source={loaded.source}
            script={loaded.script}
            frame="card"
            title={title}
            onHeight={setHeight}
            onError={setError}
          />
          {clipped ? (
            <button
              type="button"
              className="visual-fade pressable"
              onClick={() => setOpen(true)}
              aria-label="Show the whole chart"
            >
              <span>Show all</span>
            </button>
          ) : null}
        </div>
      )}
      {open ? (
        <Viewer
          title={title}
          source={loaded.source}
          script={loaded.script}
          actions={actions}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </figure>
  );
};
