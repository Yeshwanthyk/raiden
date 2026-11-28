import { pierreDark, pierreLight } from "@pierre/highlights";
import { createHighlightsPlugin } from "@pierre/words/highlights";
import { createMermaidPlugin } from "@pierre/words/mermaid";
import { Markdown as WordsMarkdown } from "@pierre/words/react";
import type { Components, ControlsConfig, PluginConfig } from "@pierre/words/react";
import { render } from "pele";
import { useMemo } from "react";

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

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

const DIFF = /^diff --git /u;

const PREFIXED = /^diff --git "?a\/.+ "?b\//u;

const HEADER =
  /^(?:index [\da-f]+\.\.|--- |\+\+\+ |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename (?:from|to) |copy (?:from|to) |Binary files |GIT binary patch|@@)/u;

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u;

const BODY = /^[ +\-\\]/u;

const opensDiff = (lines: ReadonlyArray<string>, at: number) => {
  const line = lines[at] ?? "";

  return DIFF.test(line) && (PREFIXED.test(line) || HEADER.test(lines[at + 1] ?? ""));
};

const opensPatch = (lines: ReadonlyArray<string>, at: number) =>
  opensDiff(lines, at) ||
  ((lines[at] ?? "").startsWith("--- ") &&
    (lines[at + 1] ?? "").startsWith("+++ ") &&
    HUNK.test(lines[at + 2] ?? ""));

const diffEnd = (lines: ReadonlyArray<string>, from: number) => {
  let before = 0;

  let after = 0;

  let hunk = false;

  let end = from + 1;

  for (let at = from + 1; at < lines.length; at += 1) {
    const line = lines[at] ?? "";

    const counted = before > 0 || after > 0;

    const blank = line.trim() === "";

    const body = hunk && (counted ? blank || BODY.test(line) : !blank && BODY.test(line));

    if (!body && !HEADER.test(line) && !opensDiff(lines, at)) {
      break;
    }

    if (body) {
      before -= line.startsWith("+") || line.startsWith("\\") ? 0 : 1;
      after -= line.startsWith("-") || line.startsWith("\\") ? 0 : 1;
    } else {
      const counts = HUNK.exec(line);

      hunk = line.startsWith("@@");
      before = counts === null ? 0 : Number(counts[1] ?? 1);
      after = counts === null ? 0 : Number(counts[2] ?? 1);
    }

    if (!blank || (counted && line !== "")) {
      end = at + 1;
    }
  }

  return end;
};

const closesAt = (lines: ReadonlyArray<string>, at: number, mark: string) => {
  const [, found = "", rest = ""] = FENCE.exec(lines[at] ?? "") ?? [];

  return mark !== "" && found.startsWith(mark) && rest.trim() === "";
};

const fencedDiff = (lines: ReadonlyArray<string>, at: number) => {
  const [, mark = "", info = ""] = FENCE.exec(lines[at] ?? "") ?? [];

  if (info.trim() !== "diff" || !opensPatch(lines, at + 1)) {
    return undefined;
  }

  const end = diffEnd(lines, at + 1);

  const diff = lines.slice(at + 1, end);

  return closesAt(lines, end, mark) && diff.some((_, index) => closesAt(diff, index, mark))
    ? { diff, end: end + 1 }
    : undefined;
};

const fenceFor = (lines: ReadonlyArray<string>) => {
  const runs = lines.flatMap((line) => (line.match(/`+/gu) ?? []).map((run) => run.length));

  return "`".repeat(Math.max(3, ...runs.map((run) => run + 1)));
};

export const fenceDiffs = (text: string) => {
  if (!text.includes("diff --git ") && !text.includes("\n--- ")) {
    return text;
  }

  const lines = text.split("\n");

  const out: Array<string> = [];

  let open: string | undefined;

  let at = 0;

  while (at < lines.length) {
    const line = lines[at] ?? "";

    const bare = open === undefined && opensDiff(lines, at) ? diffEnd(lines, at) : undefined;

    const held =
      bare === undefined
        ? open === undefined
          ? fencedDiff(lines, at)
          : undefined
        : { diff: lines.slice(at, bare), end: bare };

    if (held !== undefined) {
      const fence = fenceFor(held.diff);

      out.push(`${fence}diff`, ...held.diff, fence);
      at = held.end;
    } else {
      const [, mark = "", rest = ""] = FENCE.exec(line) ?? [];

      if (open === undefined && mark !== "") {
        open = mark;
      } else if (open !== undefined && mark.startsWith(open) && rest.trim() === "") {
        open = undefined;
      }

      out.push(line);
      at += 1;
    }
  }

  return out.join("\n");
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
