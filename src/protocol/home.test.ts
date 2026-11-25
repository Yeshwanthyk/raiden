import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { Repo } from "./repo.ts";

const decodes = Schema.is(Repo);

describe("Repo", () => {
  it("takes owner/name with dots, dashes and underscores", () => {
    expect(
      ["acme/widget", "a.b/c-d_e", "acme/.github", "acme/..x", "x/a.."].map(decodes),
    ).toStrictEqual([true, true, true, true, true]);
  });

  it("refuses an owner or name made only of dots", () => {
    expect(
      ["./widget", "../widget", ".../widget", "acme/.", "acme/..", "acme/...", "../.."].map(
        decodes,
      ),
    ).toStrictEqual([false, false, false, false, false, false, false]);
  });

  it("refuses anything but one slash between two bounded segments", () => {
    expect(
      ["acme", "acme/", "/widget", "acme/widget/x", "acme widget/x", `a/${"b".repeat(101)}`].map(
        decodes,
      ),
    ).toStrictEqual([false, false, false, false, false, false]);
  });
});
