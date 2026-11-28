import { Schema } from "effect";
import { mountAsync } from "pele/lazy";
import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { Components, ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { VISUAL_CHARS, VisualSource } from "../protocol/visual.ts";
import { InlineVisual } from "./visual.tsx";
import { CodeBlock } from "./code-block.tsx";

type Element = NonNullable<ExtraProps["node"]>;

type ElementContent = Element["children"][number];

const Diagram = ({ source }: { source: string }) => {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = host.current;

    if (element === null) {
      return;
    }

    let gone = false;
    let mounted: { destroy(): void } | undefined;

    setFailed(false);
    void mountAsync(element, source, { onError: () => setFailed(true) }).then(
      (done) => {
        if (gone) {
          done.destroy();

          return;
        }

        mounted = done;

        if (done.error !== undefined) {
          setFailed(true);
        }
      },
      () => setFailed(true),
    );

    return () => {
      gone = true;
      mounted?.destroy();
    };
  }, [source]);

  return (
    <figure className="diagram" data-failed={failed ? "true" : undefined}>
      <div ref={host} hidden={failed} />
      {failed ? (
        <>
          <figcaption>Couldn&rsquo;t draw this diagram</figcaption>
          <pre>
            <code>{source}</code>
          </pre>
        </>
      ) : null}
    </figure>
  );
};

const textOf: (nodes: ReadonlyArray<ElementContent>) => string = (nodes) =>
  nodes.map(textIn).join("");

const textIn = (node: ElementContent) => {
  if (node.type === "text") {
    return node.value;
  }

  return node.type === "element" ? textOf(node.children) : "";
};

const LANGUAGE = /^language-(.+)$/u;

const SHELLS = new Set(["sh", "bash", "zsh", "shell", "console"]);

const blockIn = (pre: Element | undefined) => {
  const code = pre?.children[0];

  if (code?.type !== "element" || code.tagName !== "code") {
    return undefined;
  }

  const classes = code.properties.className;

  const lang = Array.isArray(classes)
    ? (classes.flatMap((name) => LANGUAGE.exec(String(name))?.[1] ?? [])[0] ?? "")
    : "";

  return { lang: lang.toLowerCase(), source: textOf(code.children).replace(/\n$/u, "") };
};

const Fence = ({ lang, source }: { lang: string; source: string }) => {
  const shell = SHELLS.has(lang);

  return (
    <CodeBlock
      code={source}
      title={lang === "" ? undefined : lang}
      icon={shell ? "terminal" : "file"}
      lineNumbers={!shell && lang !== "diff" && source.split("\n").length > 3}
      diff={lang === "diff"}
      collapseAfter={24}
    />
  );
};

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

const isVisual = Schema.is(VisualSource);

const components = (settled: boolean, visuals?: ReadonlyMap<number, number>) =>
  ({
    a: ({ node, children, href, title, ...props }) => {
      const short =
        href !== undefined && node !== undefined && textOf(node.children) === href
          ? bareLinkLabel(href)
          : undefined;

      return (
        <a
          {...props}
          href={href}
          title={title ?? (short === undefined ? undefined : href)}
          target="_blank"
          rel="noreferrer"
        >
          {short ?? children}
        </a>
      );
    },
    pre: ({ node, ...props }) => {
      const block = blockIn(node);

      if (visuals !== undefined && block?.lang === "viz") {
        if (
          settled &&
          node?.position !== undefined &&
          visuals.get(node.position.start.line) === node.position.end.line &&
          isVisual(block.source)
        ) {
          return <InlineVisual source={block.source} />;
        }

        return (
          <pre>
            <code className="language-viz">
              {block.source.slice(0, VISUAL_CHARS)}
              {block.source.length > VISUAL_CHARS ? "…" : ""}
            </code>
          </pre>
        );
      }

      if (!settled || block === undefined) {
        return <pre {...props} />;
      }

      return block.lang === "mermaid" ? <Diagram source={block.source} /> : <Fence {...block} />;
    },
  }) satisfies Components;

const drawn = components(true);

const typed = components(false);

const streamingAssistant = components(false, new Map());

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

      if (open === undefined) {
        open = mark === "" || (mark.startsWith("`") && rest.includes("`")) ? undefined : mark;
      } else if (mark.startsWith(open) && rest.trim() === "") {
        open = undefined;
      }

      out.push(line);
      at += 1;
    }
  }

  return out.join("\n");
};

const MAX_VISUALS = 4;

const closedVisuals = (text: string) => {
  const closed = new Map<number, number>();
  const lines = text.split(/\r\n?|\n/u);
  let open: { mark: string; line: number; viz: boolean } | undefined;

  for (const [at, line] of lines.entries()) {
    const [, mark, rest = ""] = FENCE.exec(line) ?? [];

    if (mark === undefined) {
      continue;
    }

    if (open === undefined) {
      if (!mark.startsWith("`") || !rest.includes("`")) {
        open = { mark, line: at + 1, viz: /^viz(?:\s|$)/iu.test(rest.trim()) };
      }
    } else if (mark.startsWith(open.mark) && rest.trim() === "") {
      if (open.viz) {
        closed.set(open.line, at + 1);

        if (closed.size === MAX_VISUALS) {
          break;
        }
      }

      open = undefined;
    }
  }

  return closed;
};

export const Markdown = ({
  text,
  streaming = false,
  assistant = false,
}: {
  text: string;
  streaming?: boolean;
  assistant?: boolean;
}) => {
  const body = fenceDiffs(text);

  const parts = useMemo(
    () =>
      assistant
        ? streaming
          ? streamingAssistant
          : components(true, closedVisuals(body))
        : streaming
          ? typed
          : drawn,
    [assistant, body, streaming],
  );

  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={parts}>
      {body}
    </ReactMarkdown>
  );
};
