import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { fenceDiffs } from "../protocol/markdown.ts";
import { Markdown } from "./markdown.tsx";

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

  it("renders mermaid diagrams as inline SVG", () => {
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

  it("highlights fenced code blocks with language, line numbers, and copy control", () => {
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
});
