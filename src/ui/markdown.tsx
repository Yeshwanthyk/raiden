import { Markdown as WordsMarkdown } from "@pierre/words/react";
import type {
  CodeHighlighterPlugin,
  Components,
  ControlsConfig,
  MermaidPlugin,
  PluginConfig,
} from "@pierre/words/react";
import { useEffect, useMemo, useState } from "react";
import { fenceDiffs } from "../protocol/markdown.ts";

const GITHUB_LINK =
  /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(pull|issues|commit)\/([^/?#]+)(?:#([^?]+))?/u;

export const bareLinkLabel = (href: string) => {
  const match = GITHUB_LINK.exec(href);

  if (match === null) {
    return undefined;
  }

  const [, kind, id = "", hash = ""] = match;

  if (kind === "commit") {
    return id.slice(0, 7);
  }

  const base = kind === "pull" ? `PR #${id}` : `Issue #${id}`;

  if (hash.startsWith("issuecomment-")) {
    return `${base} (comment)`;
  }

  if (hash.startsWith("discussion_r") || hash.startsWith("pullrequestreview-")) {
    return `${base} (review)`;
  }

  return base;
};

const ANCHOR = /^<a\b([^>]*)>([\s\S]*?)<\/a>$/u;

const HREF = /\bhref="([^"]+)"/u;

const enhanceLink = (html: string) => {
  const match = ANCHOR.exec(html);

  if (match === null) {
    return html;
  }

  const [, rawAttrs = "", inner = ""] = match;

  const hrefMatch = HREF.exec(rawAttrs);

  if (hrefMatch === null) {
    return html;
  }

  const href = hrefMatch[1] ?? "";

  const short = inner === href ? bareLinkLabel(href) : undefined;

  const titleAttr = short !== undefined && !/\btitle="/u.test(rawAttrs) ? ` title="${href}"` : "";

  const externalAttr = /\btarget="/u.test(rawAttrs) ? "" : ' target="_blank" rel="noreferrer"';

  return `<a${rawAttrs}${titleAttr}${externalAttr}>${short ?? inner}</a>`;
};

const CODE_FENCE = /(?:`{3,}|~{3,})[ \t]*(?!mermaid(?:\s|$))[^\s`~]/u;
const MERMAID_FENCE = /(?:`{3,}|~{3,})[ \t]*mermaid(?:\s|$)/u;

export const needsCodeHighlight = (content: string) => CODE_FENCE.test(content);
export const needsMermaid = (content: string) => MERMAID_FENCE.test(content);

export const createPluginLoader = <T,>(load: () => Promise<T>) => {
  let value: T | undefined;
  let pending: Promise<T | undefined> | undefined;

  return {
    current: () => value,
    load: () =>
      value !== undefined
        ? Promise.resolve(value)
        : (pending ??= load()
            .then((loaded) => (value = loaded))
            .catch(() => undefined)
            .finally(() => {
              pending = undefined;
            })),
  };
};

const codeLoader = createPluginLoader(async () => (await import("./markdown-code.ts")).codePlugin);

const mermaidLoader = createPluginLoader(
  async () => (await import("./markdown-mermaid.ts")).mermaidPlugin,
);

export const loadMarkdownPlugins = () => Promise.all([codeLoader.load(), mermaidLoader.load()]);

const EMPTY_PLUGINS: PluginConfig = {};
let codePlugins: PluginConfig | undefined;
let mermaidPlugins: PluginConfig | undefined;
let allPlugins: PluginConfig | undefined;

const pluginsFor = (
  code: CodeHighlighterPlugin | undefined,
  mermaid: MermaidPlugin | undefined,
) => {
  if (code !== undefined && mermaid !== undefined) {
    return (allPlugins ??= { code, mermaid });
  }

  if (code !== undefined) {
    return (codePlugins ??= { code });
  }

  if (mermaid !== undefined) {
    return (mermaidPlugins ??= { mermaid });
  }

  return EMPTY_PLUGINS;
};

const useLazyPlugin = <T,>(loader: ReturnType<typeof createPluginLoader<T>>, needed: boolean) => {
  const [plugin, setPlugin] = useState(loader.current);
  const resolved = plugin ?? (needed ? loader.current() : undefined);

  useEffect(() => {
    if (!needed || resolved !== undefined) {
      return;
    }

    let active = true;

    void loader.load().then((loaded) => {
      if (active && loaded !== undefined) {
        setPlugin(loaded);
      }
    });

    return () => {
      active = false;
    };
  }, [loader, needed, resolved]);

  return resolved;
};

const COMPONENTS: Components = {
  a: enhanceLink,
};

const TEXT_ONLY: Components = {
  a: enhanceLink,
  img: () => "",
};

const CONTROLS: ControlsConfig = {
  code: { copy: true, download: false },
};

export const Markdown = ({
  text,
  streaming = false,
  images = true,
}: {
  text: string;
  streaming?: boolean;
  images?: boolean;
}) => {
  const content = useMemo(() => fenceDiffs(text), [text]);
  const code = useLazyPlugin(codeLoader, needsCodeHighlight(content));
  const mermaid = useLazyPlugin(mermaidLoader, images && needsMermaid(content));

  return (
    <WordsMarkdown
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      animated={streaming}
      plugins={pluginsFor(code, images ? mermaid : undefined)}
      components={images ? COMPONENTS : TEXT_ONLY}
      controls={CONTROLS}
      lineNumbers
    >
      {content}
    </WordsMarkdown>
  );
};
