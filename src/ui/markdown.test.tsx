import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VISUAL_CHARS } from "../protocol/visual.ts";
import { fenceDiffs, Markdown } from "./markdown.tsx";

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

const html = (text: string, streaming = false, assistant = false) =>
  renderToStaticMarkup(<Markdown text={text} streaming={streaming} assistant={assistant} />);

describe("Markdown", () => {
  it("renders GitHub Markdown", () => {
    const out = html("**bold** and `code`\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done");

    expect(out).toContain("<strong>bold</strong>");
    expect(out).toContain("<code>code</code>");
    expect(out).toContain("<table>");
    expect(out).toContain('type="checkbox"');
  });

  it("never passes raw HTML through", () => {
    const out = html('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">');

    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
  });

  it("opens links in a new tab without a referrer", () => {
    expect(html("[raiden](https://example.com)")).toContain(
      '<a href="https://example.com" target="_blank" rel="noreferrer">raiden</a>',
    );
  });

  it("shortens bare GitHub PR, issue, and commit URLs while keeping custom labels", () => {
    expect(html("See https://github.com/org/repo/pull/49#issuecomment-123")).toContain(
      '<a href="https://github.com/org/repo/pull/49#issuecomment-123" title="https://github.com/org/repo/pull/49#issuecomment-123" target="_blank" rel="noreferrer">PR #49 (comment)</a>',
    );
    expect(html("See https://github.com/org/repo/pull/49")).toContain(">PR #49</a>");
    expect(html("See https://github.com/org/repo/issues/12")).toContain(">Issue #12</a>");
    expect(html("See https://github.com/org/repo/commit/abcdef1234567")).toContain(">abcdef1</a>");
    expect(html("[custom](https://github.com/org/repo/pull/49)")).toContain(">custom</a>");
  });

  it("drops javascript links", () => {
    expect(html("[x](javascript:alert(1))")).not.toContain("javascript:");
  });

  it("draws a viz fence only after streaming finishes", () => {
    const fence = "```viz\n== graph Path\na: Start\n```";

    expect(html(fence)).not.toContain("Loading chart");
    expect(html(fence, false, true)).toContain("Loading chart");
    expect(html(fence, true, true)).toContain('<code class="language-viz">== graph Path');
  });

  it("keeps incomplete and surplus assistant charts as source", () => {
    const open = "~~~~viz\n== graph X\n~~~";
    const closed = `${open}\n~~~~~`;

    expect(html(open, false, true)).not.toContain("Loading chart");
    const out = html(Array.from({ length: 6 }, () => closed).join("\n"), false, true);

    expect(out.match(/Loading chart/gu)).toHaveLength(4);
    expect(out.match(/language-viz/gu)).toHaveLength(2);
  });

  it("shows invalid viz as escaped, bounded source", () => {
    expect(html("```viz\n== graph X\n</script>\n```", false, true)).toContain("&lt;/script&gt;");
    const long = `~~~viz\n== graph X\n${"x".repeat(VISUAL_CHARS)}tail\n~~~`;

    for (const streaming of [true, false]) {
      expect(html(long, streaming, true)).toContain("…</code>");
      expect(html(long, streaming, true)).not.toContain("tail");
    }
  });

  it("draws a settled mermaid block as a diagram", () => {
    const out = html(DIAGRAM);

    expect(out).toContain('<figure class="diagram">');
    expect(out).not.toContain("<pre");
  });

  it("shows a streaming mermaid block as source until the reply settles", () => {
    const out = html(DIAGRAM, true);

    expect(out).not.toContain("diagram");
    expect(out).toContain('<code class="language-mermaid">flowchart LR');
  });

  it("shows an unfenced diff as a diff block", () => {
    const out = html(`Here it is:\n${DIFF}\n\nThat **fixes** it.\n\n- one`);

    expect(out).toContain('<p>Here it is:</p>\n<figure class="code-block"');
    expect(out).toContain("<span>diff</span>");
    expect(out).toContain('data-kind="hunk">@@ -1,3 +1,3 @@\n');
    expect(out).toContain('data-kind="removed">-const b = 2;\n');
    expect(out).toContain('data-kind="added">+const b = 3;\n');
    expect(out).toContain('data-kind="default">--- a/src/a.ts\n');
    expect(out).toContain('data-kind="default"> const c = 1;\n</span></code></pre>');
    expect(out).toContain('data-numbers="false"');
    expect(out).toContain("<p>That <strong>fixes</strong> it.</p>");
    expect(out).toContain("<li>one</li>");
  });

  it("keeps several files of an unfenced diff in one block", () => {
    const out = html(`${DIFF}\n${DIFF}`);

    expect(out.match(/<figure/gu)).toHaveLength(1);
    expect(out.match(/diff --git/gu)).toHaveLength(2);
    expect(out).not.toContain("more lines");
  });

  it("folds a diff longer than 24 lines", () => {
    const out = html(`${DIFF}\n${DIFF}\n${DIFF}`);

    expect(out.match(/class="code-line"/gu)).toHaveLength(24);
    expect(out).toContain('class="code-block-more pressable" aria-expanded="false"');
    expect(out).toContain("Show 3 more lines");
  });

  it("holds an unfenced diff whose lines are fences themselves", () => {
    const out = html(
      "diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1,3 +1,5 @@\n # Title\n ```sh\n ```\n+```ts\n+```\n\nDone.",
    );

    expect(out.match(/<figure/gu)).toHaveLength(1);
    expect(out).toContain('data-kind="default"> ```sh\n');
    expect(out).toContain('data-kind="added">+```\n</span></code></pre>');
    expect(out).toContain("<p>Done.</p>");
  });

  it("holds a fenced diff whose lines would close its fence", () => {
    const out = html(
      "```diff\n--- a/a.md\n+++ b/a.md\n@@ -1,2 +1,3 @@\n ```\n+```ts\n ```\n```\n\nDone.",
    );

    expect(out.match(/<figure/gu)).toHaveLength(1);
    expect(out).toContain('data-kind="added">+```ts\n');
    expect(out).toContain('data-kind="default"> ```\n</span></code></pre>');
    expect(out).toContain("<p>Done.</p>");
  });

  it("keeps a diff plain while it is still streaming", () => {
    const out = html("diff --git a/a.ts b/a.ts\nindex 1..2", true);

    expect(out).toContain('<pre><code class="language-diff">diff --git a/a.ts b/a.ts\nindex 1..2');
    expect(out).not.toContain("code-block");
  });

  it("leaves fenced diffs and prose about diffs alone", () => {
    const fenced = `\`\`\`diff\n${DIFF}\n\`\`\``;

    const tilded = `~~~~\n~~~\n${DIFF}\n~~~~`;

    const prose = "diff --git is the first line.\n\nRun `diff --git` first.\n\n- a\n+ b";

    expect(fenceDiffs(fenced)).toBe(fenced);
    expect(fenceDiffs(tilded)).toBe(tilded);
    expect(fenceDiffs(prose)).toBe(prose);
    expect(html(fenced).match(/<figure/gu)).toHaveLength(1);
  });

  it("gives a fenced block its language, wrap and copy", () => {
    const out = html("```ts\nconst a = 1;\n```");

    expect(out).toContain("<span>ts</span>");
    expect(out).toContain('aria-label="Wrap lines" aria-pressed="false"');
    expect(out).toContain('aria-label="Copy"');
    expect(out).toContain("const a = 1;");
  });

  it("numbers lines past three, except in a shell block", () => {
    expect(html("```ts\na\nb\nc\nd\n```")).toContain('data-numbers="true"');
    expect(html("```ts\na\nb\nc\n```")).toContain('data-numbers="false"');
    expect(html("```sh\na\nb\nc\nd\n```")).toContain('data-numbers="false"');
  });

  it("offers copy on a block without a language", () => {
    const out = html("```\nplain\n```");

    expect(out).toContain('aria-label="Copy"');
  });

  it("keeps a code block plain while it is still streaming", () => {
    const out = html("```ts\nconst a = 1;", true);

    expect(out).toContain('<pre><code class="language-ts">const a = 1;');
    expect(out).not.toContain("code-block");
  });
});
