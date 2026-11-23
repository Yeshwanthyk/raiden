import { describe, expect, it } from "vitest";
import { frontmatter } from "./frontmatter.ts";

describe("frontmatter", () => {
  it("reads a plain name and description", () => {
    expect(
      frontmatter("---\nname: diagnose\ndescription: Find the root cause.\n---\n# Body\n"),
    ).toEqual({ name: "diagnose", description: "Find the root cause." });
  });

  it("unquotes single and double quoted values", () => {
    expect(frontmatter(`---\nname: 'it''s'\ndescription: "Say \\"hi\\" twice."\n---\n`)).toEqual({
      name: "it's",
      description: 'Say "hi" twice.',
    });
  });

  it("folds block scalars and indented continuation lines", () => {
    expect(
      frontmatter("---\nname: fold\ndescription: >-\n  First line\n  second line.\nother: x\n---\n")
        .description,
    ).toBe("First line second line.");

    expect(frontmatter("---\ndescription: Starts here\n  and goes on.\nname: wrap\n---\n")).toEqual(
      { name: "wrap", description: "Starts here and goes on." },
    );
  });

  it("reads CRLF files", () => {
    expect(frontmatter("---\r\nname: crlf\r\ndescription: Windows.\r\n---\r\n").description).toBe(
      "Windows.",
    );
  });

  it("finds nothing without a leading frontmatter block", () => {
    expect(frontmatter("# Title\n\nname: not-frontmatter\n")).toEqual({
      name: undefined,
      description: undefined,
    });

    expect(frontmatter("---\nname: open\n")).toEqual({ name: undefined, description: undefined });
  });

  it("ignores keys that only start like a field", () => {
    expect(frontmatter("---\ndescriptions: wrong\nname: x\n---\n").description).toBeUndefined();
  });
});
