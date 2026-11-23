import { describe, expect, it } from "vitest";
import { DEFAULT_SOURCE, INSTRUCTIONS_BYTES } from "../protocol/skills.ts";
import type { SkillsStatus } from "../protocol/skills.ts";
import { ago, instructionsState, skillsState } from "./settings.tsx";

const NOW = Date.UTC(2026, 0, 2, 12);

const EMPTY = {
  source: DEFAULT_SOURCE,
  sha: null,
  syncedAt: null,
  skills: [],
  skipped: [],
  error: null,
  syncing: false,
} satisfies SkillsStatus;

describe("skills section state", () => {
  it("moves from empty to synced to failed, with syncing first", () => {
    const synced = { ...EMPTY, sha: "a".repeat(40), syncedAt: NOW };

    expect(skillsState(EMPTY, false)).toBe("empty");
    expect(skillsState(synced, false)).toBe("synced");
    expect(skillsState({ ...synced, error: { message: "No.", at: NOW } }, false)).toBe("failed");
    expect(skillsState({ ...synced, syncing: true }, false)).toBe("syncing");
    expect(skillsState(EMPTY, true)).toBe("syncing");
  });

  it("says how long ago a sync ran", () => {
    expect(ago(NOW - 2 * 3600 * 1000, NOW)).toMatch(/2 hours ago/u);
    expect(ago(NOW - 10 * 1000, NOW)).toMatch(/now/u);
    expect(ago(NOW + 5000, NOW)).toMatch(/now/u);
  });
});

describe("instructions section state", () => {
  it("is clean, dirty, saving or over the byte limit", () => {
    expect(instructionsState("same", "same", false)).toBe("clean");
    expect(instructionsState("new", "old", false)).toBe("dirty");
    expect(instructionsState("new", "old", true)).toBe("saving");
    expect(instructionsState("é".repeat(INSTRUCTIONS_BYTES / 2 + 1), "", false)).toBe("over");
    expect(instructionsState("é".repeat(INSTRUCTIONS_BYTES / 2), "", false)).toBe("dirty");
  });
});
