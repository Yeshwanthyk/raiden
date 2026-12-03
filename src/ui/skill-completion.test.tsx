import { describe, expect, it } from "vitest";
import { skillCompletion, skillPrefix } from "./skill-completion.ts";

describe("skill completion in a chat draft", () => {
  it.each([
    ["$", ""],
    ["Use\n$Repo.v2_3-x", "Repo.v2_3-x"],
    ["cost$repo", undefined],
    ["$-repo", undefined],
    ["$repo ", undefined],
    ["no trigger", undefined],
  ] as const)("reads the active prefix in %j", (draft, prefix) => {
    expect(skillPrefix(draft, draft.length)).toBe(prefix);
  });

  it("has no completion without a current caret", () => {
    expect(skillCompletion("$repo", -1, "repo-setup")).toBeUndefined();
    expect(skillCompletion("$repo", 6, "repo-setup")).toBeUndefined();
  });

  it.each([
    ["", " "],
    ["next", " next"],
    [" next", " next"],
    ["\nnext", "\nnext"],
  ])("leaves the text after the caret intact: %j", (suffix, after) => {
    const before = "📝 use ";
    const caret = before.length + 3;
    const draft = `${before}$re${suffix}`;
    const edit = skillCompletion(draft, caret, "repo-setup");
    expect(edit).toBeDefined();

    if (edit) {
      expect(draft.slice(0, edit.start) + edit.replacement + draft.slice(edit.end)).toBe(
        `${before}$repo-setup${after}`,
      );
    }
  });
});
