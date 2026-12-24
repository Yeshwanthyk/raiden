import { Option, Schema } from "effect";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { HTML_TALLEST, HtmlMessage, htmlDoc } from "../protocol/html.ts";
import { visualSource } from "../protocol/client.ts";
import { visualDoc, visualTitle } from "../protocol/visual.ts";
import type { VisualFrame } from "../protocol/visual.ts";
import { Icon, Spinner } from "./icon.tsx";
import { PAGE } from "./sessions.tsx";

const messageOf = Schema.decodeUnknownOption(HtmlMessage);

type Artifact =
  | { readonly kind: "chart"; readonly script: string; readonly source: string }
  | { readonly kind: "html"; readonly theme: "light" | "dark"; readonly source: string };

let renderer: Promise<string> | undefined;

const rendererOf = () => {
  renderer ??= import("../../vendor/viz/viz.js?raw").then((module) => module.default);

  return renderer;
};

type Loaded<A> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: A }
  | { readonly kind: "failed"; readonly error: string };

export const createSourceHook = <A,>(load: (session: string, rev: number) => Promise<A>) => {
  const sources = new Map<string, Promise<A>>();

  return function useSource(session: string, rev: number) {
    const [loaded, setLoaded] = useState<Loaded<A>>({ kind: "loading" });

    useEffect(() => {
      const key = `${session}/${rev}`;
      let current = true;

      void (async () => {
        const pending = sources.get(key) ?? load(session, rev);

        sources.set(key, pending);

        try {
          const value = await pending;

          if (current) {
            setLoaded({ kind: "ready", value });
          }
        } catch (error) {
          if (sources.get(key) === pending) {
            sources.delete(key);
          }

          if (current) {
            setLoaded({ kind: "failed", error: String(error) });
          }
        }
      })();

      return () => {
        current = false;
      };
    }, [session, rev]);

    return loaded;
  };
};

const useChart = createSourceHook(async (session, rev) => {
  const [source, script] = await Promise.all([visualSource(PAGE, session, rev), rendererOf()]);

  return { kind: "chart", source, script } as const;
});

export const Frame = ({
  artifact,
  frame,
  title,
  scripts = true,
  onHeight,
  onError,
}: {
  artifact: Artifact;
  frame: VisualFrame;
  title: string;
  scripts?: boolean;
  onHeight: (height: number) => void;
  onError: (error: string) => void;
}) => {
  const ref = useRef<HTMLIFrameElement>(null);
  const html = artifact.kind === "html";

  const doc = useMemo(
    () =>
      artifact.kind === "html"
        ? htmlDoc(artifact.source, artifact.theme)
        : visualDoc(artifact.source, artifact.script, frame),
    [artifact, frame],
  );

  useEffect(() => {
    const heard = (event: MessageEvent) => {
      if (event.source === null || event.source !== ref.current?.contentWindow) {
        return;
      }

      Option.map(messageOf(event.data), (message) =>
        "height" in message
          ? onHeight(Math.min(HTML_TALLEST, Math.max(html ? 40 : 0, message.height)))
          : onError(message.error),
      );
    };

    window.addEventListener("message", heard);

    return () => window.removeEventListener("message", heard);
  }, [html, onHeight, onError]);

  return (
    <iframe
      ref={ref}
      className={html ? "html-render-frame" : "visual-frame"}
      title={title}
      sandbox={scripts ? "allow-scripts" : ""}
      referrerPolicy="no-referrer"
      srcDoc={doc}
    />
  );
};

export const Viewer = ({
  title,
  artifact,
  scripts = true,
  actions,
  onClose,
}: {
  title: string;
  artifact: Artifact;
  scripts?: boolean;
  actions?: ReactNode;
  onClose: () => void;
}) => {
  const titleId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);

  const [height, setHeight] = useState(artifact.kind === "html" ? 320 : 0);

  const [error, setError] = useState<string>();

  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;

    dialog?.showModal();

    return () => dialog?.close();
  }, []);

  const copy = async () => {
    await navigator.clipboard.writeText(artifact.source).then(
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
          {copied ? "Copied" : artifact.kind === "html" ? "Copy HTML" : "Copy source"}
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
        {error === undefined ? null : (
          <VisualError error={error} chart={artifact.kind === "chart"} />
        )}
        <div className="visual-viewer-frame" style={{ height: height === 0 ? undefined : height }}>
          <Frame
            artifact={artifact}
            frame="full"
            title={title}
            scripts={scripts}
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

export const VisualError = ({ error, chart = false }: { error: string; chart?: boolean }) => (
  <div className="notice visual-error" data-tone="error">
    <Icon name="alert" size={14} />
    <span>{chart ? `The chart didn’t draw: ${error}` : error}</span>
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
  const loaded = useChart(session, rev);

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

  if (loaded.kind === "failed") {
    return (
      <div className="visual" data-state="failed">
        <VisualError error={loaded.error} chart />
      </div>
    );
  }

  const title = visualTitle(loaded.value.source);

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
      {error === undefined ? null : <VisualError error={error} chart />}
      {compact ? null : (
        <div
          ref={box}
          className="visual-box"
          style={{ height: height === 0 ? undefined : height }}
          data-measured={height > 0 || undefined}
        >
          <Frame
            artifact={loaded.value}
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
          artifact={loaded.value}
          actions={actions}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </figure>
  );
};
