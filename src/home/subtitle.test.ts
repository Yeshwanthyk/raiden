import { createAI } from "agents/models/pi-ai";
import { expect, it } from "vitest";
import { generateSubtitle } from "./subtitle.ts";

const ai = createAI({ accountId: "subtitle-test", apiToken: "test" });

it("invokes Granite Micro by default and honors a configured catalog model", async () => {
  expect(await generateSubtitle(ai, "Tests passed")).toBe("Tests passed");
  expect(await generateSubtitle(ai, "Tests passed", "@cf/thinkingmachines/inkling-2-small")).toBe(
    "Alternate model",
  );
  expect(await generateSubtitle(ai, "Tests passed", "@cf/unknown/model")).toBeUndefined();
});

it.each(["Clipped", "x".repeat(121), '""', "Two\nlines", "  "])(
  "returns no subtitle for rejected output or missing facts",
  async (facts) => {
    expect(await generateSubtitle(ai, facts)).toBeUndefined();
  },
);

it.each([
  [
    '"Homer Reader Notes: Separate Commits for Editing and Sequencing"',
    "Homer Reader Notes: Separate Commits for Editing and Sequencing",
  ],
  ['“Checking the "edit" button”', 'Checking the "edit" button'],
  ["'Checking what's saved'", "Checking what's saved"],
  ["‘Checking what’s saved’", "Checking what’s saved"],
  ['"Edit" and "Sequence"', '"Edit" and "Sequence"'],
  ['"Unmatched', '"Unmatched'],
])("unwraps only whole-line quotes in the model reply", async (output, expected) => {
  expect(await generateSubtitle(ai, output)).toBe(expected);
});
