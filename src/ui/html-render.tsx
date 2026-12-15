import { useEffect, useMemo, useState } from "react";
import { htmlSource } from "../protocol/client.ts";
import { createSourceHook, Frame, Viewer, VisualError } from "./visual.tsx";
import type { HtmlRenderArgs } from "../protocol/html.ts";
import { Icon, Spinner } from "./icon.tsx";
import { PAGE } from "./sessions.tsx";

const useHtml = createSourceHook((session, rev) => htmlSource(PAGE, session, rev));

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

export const HtmlRender = ({
  artifact,
  arrived,
}: {
  artifact: HtmlRenderArgs;
  arrived: boolean;
}) => {
  const theme = useResolvedTheme();

  const content = useMemo(
    () => ({ kind: "html", source: artifact.html, theme }) as const,
    [artifact.html, theme],
  );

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
      {error === undefined ? null : <VisualError error={error} />}
      <div className="html-render-box" style={{ height }}>
        <Frame
          frame="card"
          artifact={content}
          title={artifact.title}
          onHeight={setHeight}
          onError={setError}
        />
      </div>
      {open ? (
        <Viewer title={artifact.title} artifact={content} onClose={() => setOpen(false)} />
      ) : null}
    </figure>
  );
};

export const DeskHtml = ({
  session,
  rev,
  title,
}: {
  session: string;
  rev: number;
  title: string;
}) => {
  const state = useHtml(session, rev);

  if (state.kind === "loading") {
    return (
      <div className="visual" data-state="loading">
        <Spinner size={12} />
        <span>Loading preview…</span>
      </div>
    );
  }

  if (state.kind === "failed") {
    return <VisualError error={`Couldn’t load preview: ${state.error}`} />;
  }

  return <HtmlRender artifact={{ title, html: state.value }} arrived={false} />;
};
