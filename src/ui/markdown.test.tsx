import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { fenceDiffs } from "../protocol/markdown.ts";
import {
  createPluginLoader,
  loadMarkdownPlugins,
  Markdown,
  needsCodeHighlight,
  needsMermaid,
} from "./markdown.tsx";

const DIAGRAM = "```mermaid\nflowchart LR\n  A --> B\n```";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  "-const b = 2;",
  "+const b = 3;",
  " ",
  " const c = 1;",
].join("\n");

const html = (text: string, streaming = false) =>
  renderToStaticMarkup(<Markdown text={text} streaming={streaming} />);

describe("Markdown", () => {
  it("renders plain code and mermaid source in the same frame before lazy plugins load", () => {
    const codeOut = html("```ts\nconst a = 1;\n```");

    expect(codeOut).toContain('data-markdown="code-block" data-language="ts"');
    expect(codeOut).toContain('data-markdown="line-numbers"');
    expect(codeOut).toContain('data-code-action="copy"');
    expect(codeOut).toContain("const a = 1;");
    expect(codeOut).not.toContain("light-dark(");

    const mermaidOut = html(DIAGRAM);

    expect(mermaidOut).toContain('data-markdown="code-block" data-language="mermaid"');
    expect(mermaidOut).toContain("flowchart LR");
    expect(mermaidOut).not.toContain("<svg");
  });

  it("detects code and mermaid fences across syntax shapes and post-fenceDiffs content", () => {
    expect(needsCodeHighlight("plain **prose** with `inline`")).toBe(false);
    expect(needsMermaid("plain **prose** with `inline`")).toBe(false);
    expect(needsCodeHighlight("    const indented = 1;\n")).toBe(false);
    expect(needsCodeHighlight("```\nplain fence\n```")).toBe(false);

    expect(needsCodeHighlight("```ts\nconst a = 1;\n```")).toBe(true);
    expect(needsCodeHighlight("~~~py\nx = 1\n~~~")).toBe(true);
    expect(needsCodeHighlight("````json\n{}\n````")).toBe(true);
    expect(needsCodeHighlight("> - ```rb\n>   puts 1\n>   ```")).toBe(true);
    expect(needsCodeHighlight("1. ~~~sh\n   echo hi")).toBe(true);
    expect(needsCodeHighlight("```ts\nconst open = 1")).toBe(true);
    expect(needsCodeHighlight(fenceDiffs(DIFF))).toBe(true);
    expect(needsMermaid(fenceDiffs(DIFF))).toBe(false);

    expect(needsMermaid(DIAGRAM)).toBe(true);
    expect(needsCodeHighlight(DIAGRAM)).toBe(false);
    expect(needsMermaid("````mermaid\nflowchart LR\n  A --> B\n````")).toBe(true);
    expect(needsCodeHighlight("````mermaid\nflowchart LR\n  A --> B\n````")).toBe(false);
    expect(needsMermaid("> ~~~mermaid\n> sequenceDiagram")).toBe(true);
    expect(needsMermaid("```mermaid")).toBe(true);
  });

  it("deduplicates concurrent loads, caches success, and allows a later retry after failure", async () => {
    let calls = 0;
    const deferred = Promise.withResolvers<string>();

    const shared = createPluginLoader(() => {
      calls++;

      return deferred.promise;
    });

    const first = shared.load();
    const second = shared.load();

    expect(calls).toBe(1);
    expect(shared.current()).toBeUndefined();

    deferred.resolve("ready");

    expect(await Promise.all([first, second])).toStrictEqual(["ready", "ready"]);
    expect(shared.current()).toBe("ready");
    expect(await shared.load()).toBe("ready");
    expect(calls).toBe(1);

    let attempts = 0;

    const flaky = createPluginLoader(async () => {
      attempts++;

      if (attempts === 1) {
        throw new Error("chunk blocked");
      }

      return "recovered";
    });

    expect(await flaky.load()).toBeUndefined();
    expect(flaky.current()).toBeUndefined();
    expect(attempts).toBe(1);

    expect(await flaky.load()).toBe("recovered");
    expect(flaky.current()).toBe("recovered");
    expect(attempts).toBe(2);
  });

  it("renders GitHub Markdown", () => {
    const out = html("**bold** and `code`\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done");

    expect(out).toContain("<strong");
    expect(out).toContain("bold</strong>");
    expect(out).toContain("<code");
    expect(out).toContain("code</code>");
    expect(out).toContain("<table");
    expect(out).toContain('type="checkbox"');
  });

  it("never passes raw HTML through", () => {
    const out = html('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">');

    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
  });

  it("opens links in a new tab without a referrer", () => {
    expect(html("[raiden](https://example.com)")).toContain(
      '<a data-markdown="a" href="https://example.com" target="_blank" rel="noreferrer">raiden</a>',
    );
  });

  it("shortens bare GitHub PR, issue, and commit URLs while keeping custom labels", () => {
    expect(html("See https://github.com/org/repo/pull/49#issuecomment-123")).toContain(
      '<a data-markdown="a" href="https://github.com/org/repo/pull/49#issuecomment-123" title="https://github.com/org/repo/pull/49#issuecomment-123" target="_blank" rel="noreferrer">PR #49 (comment)</a>',
    );
    expect(html("See https://github.com/org/repo/pull/49")).toContain(">PR #49</a>");
    expect(html("See https://github.com/org/repo/issues/12")).toContain(">Issue #12</a>");
    expect(html("See https://github.com/org/repo/commit/abcdef1234567")).toContain(">abcdef1</a>");
    expect(html("[custom](https://github.com/org/repo/pull/49)")).toContain(">custom</a>");
  });

  it("drops javascript links", () => {
    expect(html("[x](javascript:alert(1))")).not.toContain("javascript:");
  });

  it("renders mermaid diagrams as inline SVG once loaded", async () => {
    await loadMarkdownPlugins();

    const out = html(DIAGRAM);

    expect(out).toContain('data-markdown="mermaid"');
    expect(out).toContain("<svg");
  });

  it("shows an unfenced diff as a highlighted diff block", () => {
    const out = html(`Here it is:\n${DIFF}\n\nThat **fixes** it.\n\n- one`);
    const text = out.replaceAll(/<[^>]+>/gu, "");

    expect(out).toContain("Here it is:");
    expect(out).toContain('data-markdown="code-block" data-language="diff"');
    expect(text).toContain("@@ -1,3 +1,3 @@");
    expect(text).toContain("-const b = 2;");
    expect(text).toContain("+const b = 3;");
    expect(out).toContain("fixes</strong>");
    expect(out).toContain("one</li>");
  });

  it("keeps several files of an unfenced diff in one block", () => {
    const out = html(`${DIFF}\n${DIFF}`);
    const text = out.replaceAll(/<[^>]+>/gu, "");

    expect(out.match(/data-markdown="code-block"/gu)).toHaveLength(1);
    expect(text.match(/diff --git/gu)).toHaveLength(2);
  });

  it("holds an unfenced diff whose lines are fences themselves", () => {
    const out = html(
      "diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1,3 +1,5 @@\n # Title\n ```sh\n ```\n+```ts\n+```\n\nDone.",
    );

    expect(out.match(/data-markdown="code-block"/gu)).toHaveLength(1);
    expect(out).toContain("Done.</p>");
  });

  it("holds a fenced diff whose lines would close its fence", () => {
    const out = html(
      "```diff\n--- a/a.md\n+++ b/a.md\n@@ -1,2 +1,3 @@\n ```\n+```ts\n ```\n```\n\nDone.",
    );

    expect(out.match(/data-markdown="code-block"/gu)).toHaveLength(1);
    expect(out).toContain("Done.</p>");
  });

  it("leaves fenced diffs and prose about diffs alone", () => {
    const fenced = `\`\`\`diff\n${DIFF}\n\`\`\``;

    const tilded = `~~~~\n~~~\n${DIFF}\n~~~~`;

    const prose = "diff --git is the first line.\n\nRun `diff --git` first.\n\n- a\n+ b";

    expect(fenceDiffs(fenced)).toBe(fenced);
    expect(fenceDiffs(tilded)).toBe(tilded);
    expect(fenceDiffs(prose)).toBe(prose);
    expect(html(fenced).match(/data-markdown="code-block"/gu)).toHaveLength(1);
  });

  it("highlights fenced code blocks with language, line numbers, and copy control once loaded", async () => {
    await loadMarkdownPlugins();

    const out = html("```ts\nconst a = 1;\n```");

    expect(out).toContain('data-language="ts"');
    expect(out).toContain('data-markdown="line-numbers"');
    expect(out).toContain('data-code-action="copy"');
    expect(out).toContain("light-dark(");
  });

  it("streams incomplete markdown fences cleanly", () => {
    const out = html("```ts\nconst a = 1;", true);

    expect(out).toContain('data-streaming="true"');
    expect(out).toContain('data-language="ts"');
    expect(out).toContain("const ");
  });

  it("loads no images or diagrams when images are off", async () => {
    await loadMarkdownPlugins();

    const remote = "https://example.com/pixel.png";
    const diagram = `\`\`\`mermaid\nflowchart LR\n  A@{ img: "${remote}" } --> B\n\`\`\``;

    const out = renderToStaticMarkup(
      <Markdown text={`Before ![pixel](${remote}) after\n\n${diagram}`} images={false} />,
    );

    expect(out).toContain("Before");
    expect(out).toContain('data-language="mermaid"');
    expect(out).not.toMatch(/<img|<image|<svg/u);
  });
});
