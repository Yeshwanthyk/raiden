import { describe, expect, it } from "vitest";
import type { Line } from "../protocol/conversation.ts";
import type { Row, SessionKind } from "../protocol/home.ts";
import { displayName } from "../protocol/list.ts";
import { Ui } from "../session/state.ts";
import { avatarOf } from "./captain.tsx";
import { headlineOf, reportOf, rosterOf } from "./crew.tsx";
import { firstUnseen, workedLabel, workedOf } from "./turns.ts";

const NOW = 1_800_000_000_000;

const HOUR = 60 * 60 * 1000;

const row = (id: string, kind: SessionKind, parent: string | null, age: number) =>
  ({
    id,
    repo: "acme/docs-site",
    prompt: "\nTidy the sidebar\nthen ship",
    title: null,
    rev: 0,
    ui: Ui.cases.ready.make({}),
    updated: NOW - age,
    kind,
    parent,
  }) satisfies Row;

const line = (id: number, role: Line["role"], at?: number) =>
  ({ id, role, text: "text", files: [], at }) satisfies Line;

describe("reportOf", () => {
  it("reads the tier, name, child and body of a crew report", () => {
    expect(reportOf("[thread Fix (the) loop (th-1a2b)]\nDone.\n\nOpened #42.")).toEqual({
      tier: "thread",
      label: "Fix (the) loop",
      child: "th-1a2b",
      body: "Done.\n\nOpened #42.",
    });
  });

  it("leaves what a person typed alone", () => {
    expect(reportOf("[thread] please look at this")).toBeUndefined();
    expect(reportOf("Read [thread A (th-1)]\nfirst")).toBeUndefined();
  });
});

describe("headlineOf", () => {
  it("keeps the underscores inside an identifier", () => {
    expect(headlineOf("Opened ui_state_review for _private and src/_internal/a_b.ts")).toBe(
      "Opened ui_state_review for _private and src/_internal/a_b.ts",
    );
  });

  it("reads the first line without its Markdown marks", () => {
    expect(headlineOf("\n## **bold**, _italic_, __strong__ and `code`\nrest")).toBe(
      "bold, italic, strong and code",
    );
    expect(headlineOf("**`ui_state_review`** is _ready_.")).toBe("ui_state_review is ready.");
  });
});

describe("rosterOf", () => {
  it("drops settled rows and subagents that went quiet a day ago", () => {
    const thread = row("thread", "session", "captain", 72 * HOUR);

    const rows = new Map(
      [
        row("captain", "captain", null, 0),
        thread,
        { ...row("settled", "session", "captain", 0), settled: true },
        row("fresh", "subagent", "thread", HOUR),
        row("stale", "subagent", "thread", 25 * HOUR),
      ].map((each) => [each.id, each] as const),
    );

    expect(rosterOf(rows, "captain", NOW).map((each) => each.id)).toEqual(["thread", "fresh"]);
  });
});

describe("displayName", () => {
  it("names an untitled Captain after its repository and a Thread after its prompt", () => {
    expect(displayName(row("a", "captain", null, 0))).toBe("Docs Site");
    expect(displayName(row("a", "session", null, 0))).toBe("Tidy the sidebar");
  });

  it("keeps a chosen name and ignores a model's bare Ready", () => {
    expect(displayName({ ...row("a", "captain", null, 0), title: " Reef " })).toBe("Reef");
    expect(displayName({ ...row("a", "captain", null, 0), title: "Ready." })).toBe("Docs Site");
  });
});

describe("avatarOf", () => {
  it("gives one Captain the same avatar every time and tells Captains apart", () => {
    const ids = Array.from({ length: 64 }, (_, index) => `captain-${index}`);

    const faces = ids.map((id) => avatarOf(id));

    expect(ids.map((id) => avatarOf(id))).toEqual(faces);

    expect(new Set(faces.map(({ portrait }) => portrait)).size).toBeGreaterThan(10);
    expect(
      faces.every(({ src }) => src.startsWith("/avatars/captain-") && src.endsWith(".png")),
    ).toBe(true);
  });
});

describe("worked", () => {
  const turn = [
    line(1, "user", 0),
    line(2, "tool"),
    line(3, "assistant", 180_000),
    line(4, "user", 200_000),
    line(5, "tool"),
    line(6, "assistant", 260_000),
  ];

  it("closes each finished turn that used tools", () => {
    expect([...workedOf(turn, false)]).toEqual([
      [2, { steps: 1, ms: 180_000 }],
      [5, { steps: 1, ms: 60_000 }],
    ]);
  });

  it("leaves the running turn and plain answers unlabelled", () => {
    expect([...workedOf(turn, true).keys()]).toEqual([2]);
    expect(workedOf([line(1, "user"), line(2, "assistant")], false).size).toBe(0);
  });

  it("reads as a duration, or as steps when the times are missing", () => {
    expect(workedLabel({ steps: 2, ms: 400 })).toBe("Worked for 1s");
    expect(workedLabel({ steps: 2, ms: 180_000 })).toBe("Worked for 3m");
    expect(workedLabel({ steps: 2, ms: 2 * HOUR + 60_000 })).toBe("Worked for 2h 1m");
    expect(workedLabel({ steps: 1, ms: undefined })).toBe("Worked through 1 step");
  });
});

describe("firstUnseen", () => {
  const lines = [line(1, "user"), line(2, "assistant"), line(3, "user"), line(4, "assistant")];

  it("starts after the last line seen", () => {
    expect(firstUnseen(lines, 2)).toBe(2);
    expect(firstUnseen(lines, 4)).toBe(-1);
  });

  it("starts at the latest answer when no line was recorded", () => {
    expect(firstUnseen(lines, 0)).toBe(3);
  });
});
