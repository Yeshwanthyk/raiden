import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { VISUAL_CHARS, visualDoc, VisualSource, visualTitle } from "./visual.ts";

const isSource = Schema.is(VisualSource);

const BOARD = "== board Migration, by table\ncolumns: queued | done\n+users: users";

describe("VisualSource", () => {
  it("takes viz grammar that opens a section", () => {
    expect(isSource(BOARD)).toBe(true);
    expect(isSource(`title Run\n\n${BOARD}`)).toBe(true);
  });

  it("refuses text that could leave the viz block, plain prose, and oversized charts", () => {
    expect(isSource(`${BOARD}\n</script><script>alert(1)`)).toBe(false);
    expect(isSource(`${BOARD}\n</SCRIPT >`)).toBe(false);
    expect(isSource(`${BOARD}\n<!-- x`)).toBe(false);
    expect(isSource("columns: queued | done")).toBe(false);
    expect(isSource(`${BOARD}\n${"x".repeat(VISUAL_CHARS)}`)).toBe(false);
  });
});

describe("visualTitle", () => {
  it("prefers the title line, then the first section title, then Chart", () => {
    expect(visualTitle(`title Nightly run\n${BOARD}`)).toBe("Nightly run");
    expect(visualTitle(BOARD)).toBe("Migration, by table");
    expect(visualTitle("== hist\n50 120")).toBe("Chart");
  });
});

describe("visualDoc", () => {
  it("locks the frame to inline code with no network, and carries the source as viz", () => {
    const doc = visualDoc(BOARD, "window.viz = 1;", "card");

    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain(`<script type="text/viz">\n${BOARD}\n</script>`);
    expect(doc).toContain("window.viz = 1;");
    expect(doc).toContain("overflow:hidden");
    expect(visualDoc(BOARD, "", "full")).not.toContain("overflow:hidden");
  });
});
