import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown.tsx";

const DIAGRAM = "```mermaid\nflowchart LR\n  A --> B\n```";

const html = (text: string, streaming = false) =>
  renderToStaticMarkup(<Markdown text={text} streaming={streaming} />);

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

  it("drops javascript links", () => {
    expect(html("[x](javascript:alert(1))")).not.toContain("javascript:");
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

  it("keeps other code blocks as code", () => {
    expect(html("```ts\nconst a = 1;\n```")).toContain('<pre><code class="language-ts">');
  });
});
