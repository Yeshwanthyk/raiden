import { pierreDark, pierreLight } from "@pierre/highlights";
import { createHighlightsPlugin } from "@pierre/words/highlights";
import { createMermaidPlugin } from "@pierre/words/mermaid";
import { Markdown as WordsMarkdown } from "@pierre/words/react";
import type { Components, ControlsConfig, PluginConfig } from "@pierre/words/react";
import { render } from "pele";
import { useMemo } from "react";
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

const PLUGINS: PluginConfig = {
  code: createHighlightsPlugin({
    themes: { light: pierreLight, dark: pierreDark },
    defaultColor: "light-dark()",
  }),
  mermaid: createMermaidPlugin({ render }),
};

const COMPONENTS: Components = {
  a: enhanceLink,
};

const CONTROLS: ControlsConfig = {
  code: { copy: true, download: false },
};

export const Markdown = ({ text, streaming = false }: { text: string; streaming?: boolean }) => {
  const content = useMemo(() => fenceDiffs(text), [text]);

  return (
    <WordsMarkdown
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      animated={streaming}
      plugins={PLUGINS}
      components={COMPONENTS}
      controls={CONTROLS}
      lineNumbers
    >
      {content}
    </WordsMarkdown>
  );
};
