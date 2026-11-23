import { describe, expect, it } from "vitest";
import { collect, folderPath, LIMITS } from "./collect.ts";
import type { Entry } from "./collect.ts";

const utf8 = new TextEncoder();

const file = (path: string, text: string, mode = 0o644) =>
  ({ path: `repo-abc/${path}`, mode, bytes: utf8.encode(text) }) satisfies Entry;

const manual = (name: string, description: string) =>
  file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${description}\n---\nBody`);

describe("collect", () => {
  it("groups files under the folder by skill, sorted, and keeps modes", () => {
    const found = collect(
      [
        manual("zeta", "Last."),
        manual("alpha", "First."),
        file("skills/alpha/scripts/run.sh", "echo", 0o755),
        file("README.md", "outside"),
        file("other/beta/SKILL.md", "---\ndescription: Not in the folder.\n---\n"),
      ],
      "skills/",
    );

    expect(found.ok).toBe(true);

    if (found.ok) {
      expect(found.skills.map((skill) => skill.name)).toEqual(["alpha", "zeta"]);
      expect(found.skills[0]?.files).toContainEqual(
        expect.objectContaining({ path: "scripts/run.sh", mode: 0o755 }),
      );
      expect(found.files).toBe(3);
    }
  });

  it("skips folders without a description or with an unsafe name", () => {
    const found = collect(
      [
        manual("good", "Fine."),
        file("skills/bare/SKILL.md", "# no frontmatter"),
        manual("bad name", "Spaces."),
        file("skills/notes/README.md", "no SKILL.md here"),
      ],
      "/skills",
    );

    expect(found).toMatchObject({ ok: true, skills: [{ name: "good" }] });

    if (found.ok) {
      expect(found.skipped).toHaveLength(2);
      expect(found.skipped.join("\n")).toContain("bare: SKILL.md has no description");
      expect(found.skipped.join("\n")).toContain("bad name:");
    }
  });

  it("drops path segments that would escape the skill folder", () => {
    const found = collect(
      [
        manual("safe", "Ok."),
        file("skills/safe/../../etc/passwd", "x"),
        file("skills/safe//x", "y"),
      ],
      "skills",
    );

    expect(found.ok && found.skills[0]?.files.map((each) => each.path)).toEqual(["SKILL.md"]);
  });

  it("takes the whole repository when the folder is empty", () => {
    expect(collect([file("solo/SKILL.md", "---\ndescription: Root.\n---\n")], "")).toMatchObject({
      ok: true,
      skills: [{ name: "solo" }],
    });
  });

  it("truncates long descriptions to 1024 characters", () => {
    const found = collect([manual("long", "x".repeat(5000))], "skills");

    expect(found.ok && found.skills[0]?.description.length).toBe(1024);
  });

  it("refuses a file over the per-file bound", () => {
    expect(
      collect([manual("big", "Big."), file("skills/big/blob", "x".repeat(200))], "skills", {
        ...LIMITS,
        fileBytes: 100,
        bytes: 1000,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("skills/big/blob") });
  });

  it("refuses more files, bytes or skills than the bounds allow", () => {
    const three = [manual("a", "A."), manual("b", "B."), manual("c", "C.")];

    expect(collect(three, "skills", { ...LIMITS, files: 2 })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("more than 2 files"),
    });
    expect(collect(three, "skills", { ...LIMITS, bytes: 80 })).toMatchObject({ ok: false });
    expect(collect(three, "skills", { ...LIMITS, skills: 2 })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("at most 2"),
    });
    expect(collect(three, "skills", { ...LIMITS, skills: 3 }).ok).toBe(true);
  });

  it("trims slashes from the folder", () => {
    expect(folderPath("/skills/nested/")).toBe("skills/nested");
  });
});
