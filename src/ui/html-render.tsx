import { Option, Schema } from "effect";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HTML_TALLEST, htmlDoc, HtmlMessage } from "../protocol/html.ts";
import type { HtmlRenderArgs } from "../protocol/html.ts";
import { Icon } from "./icon.tsx";

const messageOf = Schema.decodeUnknownOption(HtmlMessage);

const currentTheme = () => {
  const attr = document.documentElement.dataset["theme"];

  if (attr === "light" || attr === "dark") {
    return attr;
  }

  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? ("dark" as const)
    : ("light" as const);
};

const useResolvedTheme = () => {
  const [theme, setTheme] = useState<"light" | "dark">(currentTheme);

  useEffect(() => {
    const sync = () => setTheme(currentTheme());

    const observer = new MutationObserver(sync);

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const media = window.matchMedia("(prefers-color-scheme: dark)");

    media.addEventListener("change", sync);

    return () => {
      observer.disconnect();
      media.removeEventListener("change", sync);
    };
  }, []);

  return theme;
};

const SandboxFrame = ({
  html,
  title,
  theme,
  onHeight,
  onError,
}: {
  html: string;
  title: string;
  theme: "light" | "dark";
  onHeight: (height: number) => void;
  onError: (error: string) => void;
}) => {
  const ref = useRef<HTMLIFrameElement>(null);

  const doc = useMemo(() => htmlDoc(html, theme), [html, theme]);

  useEffect(() => {
    const heard = (event: MessageEvent) => {
      if (event.source === null || event.source !== ref.current?.contentWindow) {
        return;
      }

      Option.map(messageOf(event.data), (message) =>
        "height" in message
          ? onHeight(Math.min(HTML_TALLEST, Math.max(40, message.height)))
          : onError(message.error),
      );
    };

    window.addEventListener("message", heard);

    return () => window.removeEventListener("message", heard);
  }, [onHeight, onError]);

  return (
    <iframe
      ref={ref}
      className="html-render-frame"
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={doc}
    />
  );
};

const HtmlViewer = ({
  title,
  html,
  theme,
  onClose,
}: {
  title: string;
  html: string;
  theme: "light" | "dark";
  onClose: () => void;
}) => {
  const titleId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);

  const [height, setHeight] = useState(320);

  const [error, setError] = useState<string>();

  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;

    dialog?.showModal();

    return () => dialog?.close();
  }, []);

  const copy = async () => {
    await navigator.clipboard.writeText(html).then(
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
          {copied ? "Copied" : "Copy HTML"}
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
          <div className="notice visual-error" data-tone="error">
            <Icon name="alert" size={14} />
            <span>{error}</span>
          </div>
        )}
        <div className="visual-viewer-frame" style={{ height }}>
          <SandboxFrame
            html={html}
            title={title}
            theme={theme}
            onHeight={setHeight}
            onError={setError}
          />
        </div>
      </div>
    </dialog>
  );
};

export const HtmlRender = ({
  artifact,
  arrived,
}: {
  artifact: HtmlRenderArgs;
  arrived: boolean;
}) => {
  const theme = useResolvedTheme();

  const [height, setHeight] = useState(artifact.height ?? 180);

  const [error, setError] = useState<string>();

  const [open, setOpen] = useState(false);

  return (
    <figure className="html-render" data-arrived={arrived || undefined}>
      <div className="html-render-bar">
        <span className="html-render-title">{artifact.title}</span>
        <button
          type="button"
          className="html-render-expand pressable"
          onClick={() => setOpen(true)}
        >
          <Icon name="expand" size={12} />
          Expand
        </button>
      </div>
      {error === undefined ? null : (
        <div className="notice visual-error" data-tone="error">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      )}
      <div className="html-render-box" style={{ height }}>
        <SandboxFrame
          html={artifact.html}
          title={artifact.title}
          theme={theme}
          onHeight={setHeight}
          onError={setError}
        />
      </div>
      {open ? (
        <HtmlViewer
          title={artifact.title}
          html={artifact.html}
          theme={theme}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </figure>
  );
};
