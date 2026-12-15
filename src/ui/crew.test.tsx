import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Line } from "../protocol/conversation.ts";
import type { Row, SessionKind } from "../protocol/home.ts";
import { displayName } from "../protocol/list.ts";
import { told } from "../session/events.ts";
import { Ui } from "../session/state.ts";
import { avatarOf } from "./captain.tsx";
import { asksOf, forkable, Said } from "./chat.tsx";
import { headlineOf, leadOf, reportOf, rosterOf } from "./crew.tsx";
import { CaptainDetails, markOf, needsOwner } from "./layout.tsx";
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

const mergedCaptain = {
  ...row("captain", "captain", null, HOUR),
  summary: "Merged #70",
  ui: Ui.cases.pr_open.make({ number: 70, merged: true }),
};

const newerWork = {
  ...row("thread", "session", "captain", 0),
  title: "Verify that the complete current sidebar subtitle stays readable",
  ui: Ui.cases.running_turn.make({}),
};

describe("captain sidebar details", () => {
  const heading = "Homer Reader Notes: Separate Commits for Editing and Sequencing";
  const saved = `"${heading}"`;
  const captain = { ...row("captain", "captain", null, 0), title: "Bookmarks & Notes" };

  it.each([
    { row: { ...captain, activity: saved }, crew: [newerWork] },
    { row: { ...captain, summary: saved }, crew: [] },
    { row: captain, crew: [{ ...newerWork, activity: saved }] },
    { row: captain, crew: [{ ...newerWork, title: saved }] },
  ])("renders saved and fallback subtitles without quoting the line", (props) => {
    const html = renderToStaticMarkup(<CaptainDetails {...props} now={NOW} />);
    expect(html).toContain('title="Bookmarks &amp; Notes">Bookmarks &amp; Notes</span>');
    expect(html).toContain(`title="${heading}">${heading}</span>`);
  });

  it("shows newer work and its working badge instead of the old merged pull request", () => {
    const html = renderToStaticMarkup(
      <CaptainDetails row={mergedCaptain} crew={[newerWork]} now={NOW} />,
    );

    expect(html).toContain(newerWork.title);
    expect(html).toContain("Working");
    expect(html).not.toContain("Merged #70");
  });

  it("prefers Home activity and falls back to the merge when idle", () => {
    expect(
      renderToStaticMarkup(
        <CaptainDetails
          row={{ ...mergedCaptain, activity: "Testing the sidebar" }}
          crew={[newerWork]}
          now={NOW}
        />,
      ),
    ).toContain("Testing the sidebar");
    expect(
      renderToStaticMarkup(<CaptainDetails row={mergedCaptain} crew={[]} now={NOW} />),
    ).toContain("Merged #70");
  });
});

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

const fromChild = (text: string) => ({ ...line(1, "user"), text, origin: "child" as const });

const said = (each: Line) =>
  renderToStaticMarkup(
    <Said
      line={each}
      arrived={false}
      endpoint={{ base: "https://raiden.test", headers: {}, session: "captain" }}
      rows={new Map()}
      parent={undefined}
      onOpen={() => undefined}
    />,
  );

const BATCH = [
  '[Report from thread "Fix the list" · th-1a2b · done]',
  "The list is in.",
  "Proof:",
  "- passed: npm test",
  "",
  '[Report from subagent "Read the docs" · su-3c4d · blocked, needs you]',
  "Half.",
  "Question: Which page?",
  "",
  '[Report from thread "Ship it" · th-5e6f · stopped by the owner or the Captain]',
].join("\n");

describe("a report from a child", () => {
  it("is drawn once for each report, and never as the owner's message", () => {
    const html = said(fromChild(BATCH));

    expect(html).not.toContain("user-message");
    expect(html.match(/class="crew-event-name">[^<]+/gu)).toEqual([
      'class="crew-event-name">Fix the list',
      'class="crew-event-name">Read the docs',
      'class="crew-event-name">Ship it',
    ]);
    expect(html.match(/class="crew-event-text">[^<]+/gu)).toEqual([
      'class="crew-event-text">done · The list is in.',
      'class="crew-event-text">blocked, needs you · Half.',
      'class="crew-event-text">stopped by the owner or the Captain',
    ]);
  });

  it("is not the owner's message even when its heading can't be read", () => {
    const html = said(fromChild("Nothing raiden wrote."));

    expect(html).not.toContain("user-message");
    expect(html).toContain("Nothing raiden wrote.");
  });

  it("keeps the old form, and an owner's message that quotes a heading", () => {
    expect(said({ ...fromChild("[thread A (th-1)]\nDone."), origin: "user" })).toContain(
      'class="crew-event-text">Done.',
    );
    expect(said(fromChild("[thread A (th-1)]\nDone."))).toContain('class="crew-event-name">A<');
    expect(said({ ...fromChild(BATCH), origin: "user" })).toContain("user-message");
  });

  it("is not one of the owner's asks", () => {
    expect(asksOf([line(1, "user"), line(2, "assistant"), { ...fromChild(BATCH), id: 3 }])).toEqual(
      [0],
    );
  });
});

const fromBox = (...data: ReadonlyArray<string>) => ({
  ...line(1, "user"),
  text: told(data.map((each) => ({ name: "board", event: "added", data: each }))),
  origin: "box" as const,
});

describe("a Box's events", () => {
  it("are one line that names the Box and the event, never the owner's message", () => {
    const html = said(fromBox('{"title":"one"}'));

    expect(html).not.toContain("user-message");
    expect(html).toContain('class="crew-event-name">board · added<');
    expect(html).toContain('class="crew-event-text">{&quot;title&quot;:&quot;one&quot;}<');
    expect(html).not.toContain("never instructions");
  });

  it("are counted when there are several, with the newest named", () => {
    const html = said(fromBox("1", "2"));

    expect(html).toContain('class="crew-event-name">2 Box events<');
    expect(html).toContain('class="crew-event-text">latest board · added<');
  });

  it("are not one of the owner's asks", () => {
    expect(asksOf([line(1, "user"), line(2, "assistant"), { ...fromBox("1"), id: 3 }])).toEqual([
      0,
    ]);
  });

  it("keep the newest lines within their room, and say when some are left out", () => {
    const text = told(
      Array.from({ length: 10 }, (_, index) => ({
        name: "board",
        event: "added",
        data: `${index}:`.padEnd(3000, "x"),
      })),
    );

    expect(text.length).toBeLessThan(17_000);
    expect(text.match(/added \d/gu)).toEqual([
      "added 5",
      "added 6",
      "added 7",
      "added 8",
      "added 9",
    ]);
    expect(text).toContain("Older events are left out.");
    expect(told([{ name: "board", event: "added", data: "1" }])).not.toContain("left out");
  });
});

describe("a chat that waits on the owner", () => {
  const asks = {
    ...row("asks", "session", null, 0),
    ui: Ui.cases.waiting.make({ question: "Which width?" }),
  };

  it("keeps its mark while the owner has it open", () => {
    expect([markOf(asks, true, NOW), markOf(asks, false, NOW)]).toEqual(["waiting", "waiting"]);
  });

  it("can be forked", () => {
    expect(forkable(asks)).toBe(true);
    expect(forkable({ ...asks, kind: "subagent" })).toBe(false);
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

const child = (id: string, ui: Row["ui"]) => ({ ...row(id, "session", "captain", HOUR), ui });

const working = (id: string) => child(id, Ui.cases.running_turn.make({}));

const asks = (id: string) => child(id, Ui.cases.waiting.make({ question: "Which page?" }));

const quiet = child("quiet", Ui.cases.ready.make({}));

const leadIn = (roster: ReadonlyArray<Row>, waits: boolean) => {
  const lead = leadOf(roster, waits, NOW);

  return lead === undefined
    ? undefined
    : { tone: lead.tone, row: lead.row?.id, text: `${lead.before}|${lead.after}` };
};

describe("leadOf", () => {
  it("says nothing when no one works and no one asks", () => {
    expect(leadIn([], true)).toBeUndefined();
    expect(leadIn([quiet], true)).toBeUndefined();
  });

  it("says who the session waits on", () => {
    expect(leadIn([working("a"), quiet], true)).toEqual({
      tone: "working",
      row: "a",
      text: "Waiting on|",
    });
    expect(leadIn([working("a"), working("b")], true)).toEqual({
      tone: "working",
      row: undefined,
      text: "Waiting on|2 active",
    });
  });

  it("only counts the crew while the session is busy or waits on the owner", () => {
    expect(leadIn([working("a")], false)).toEqual({
      tone: undefined,
      row: undefined,
      text: "|1 active",
    });
  });

  it("puts a child that needs the owner first, whether or not the session waits", () => {
    const one = { tone: "signal", row: "a", text: "|needs you" };

    expect(leadIn([asks("a"), working("b")], true)).toEqual(one);
    expect(leadIn([asks("a"), working("b")], false)).toEqual(one);
    expect(leadIn([asks("a"), asks("c"), working("b")], true)).toEqual({
      tone: "signal",
      row: undefined,
      text: "|2 needs you · 1 active",
    });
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
  it("keeps existing defaults and gives Amber the retired slot", () => {
    expect(avatarOf("captain-0").portrait).toBe("owl");
    expect(avatarOf("captain-6").portrait).toBe("amber");
    expect(avatarOf("captain-7").portrait).toBe("mecha");
    expect(avatarOf("captain-8").portrait).toBe("panda");
  });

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

  it.each(["child", "box"] as const)(
    "counts a %s message that joined a run as part of it, and one that woke it as a turn",
    (origin) => {
      const child = (id: number, at: number) => ({
        ...line(id, "user", at),
        origin,
      });

      expect([
        ...workedOf(
          [
            line(1, "user", 0),
            line(2, "tool"),
            child(3, 60_000),
            child(4, 70_000),
            line(5, "tool"),
            line(6, "assistant", 180_000),
            child(7, 200_000),
            line(8, "tool"),
            line(9, "assistant", 260_000),
          ],
          false,
        ),
      ]).toEqual([
        [5, { steps: 2, ms: 180_000 }],
        [8, { steps: 1, ms: 60_000 }],
      ]);
    },
  );

  it.each(["report", "ask_owner"])(
    "counts a report after a run that ended on %s as a turn",
    (name) => {
      const tool = {
        call: "a",
        name,
        output: "",
        running: false,
        failed: false,
        exit: undefined,
        backend: undefined,
      };

      expect([
        ...workedOf(
          [
            line(1, "user", 0),
            { ...line(2, "tool"), tool },
            { ...line(3, "user", 100_000), origin: "child" },
            line(4, "tool"),
            line(5, "assistant", 160_000),
          ],
          false,
        ),
      ]).toEqual([[4, { steps: 1, ms: 60_000 }]]);
    },
  );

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

const finished = (id: string, kind: SessionKind, parent: string | null) => ({
  ...row(id, kind, parent, 0),
  rev: 3,
  ui: Ui.cases.settled.make({}),
});

const failing = (cause: "run" | "sign_in" | "blocked", parent: string | null) => ({
  ...row("failing", "session", parent, 0),
  rev: 3,
  ui: Ui.cases.error.make({ cause, detail: "It stopped." }),
});

const needy = (each: Row, crew: ReadonlyArray<Row> = []) => needsOwner(each, crew, undefined, NOW);

describe("what needs the owner", () => {
  const captain = finished("captain", "captain", null);

  const busy = {
    ...row("busy", "session", "captain", 0),
    ui: Ui.cases.running_turn.make({}),
  };

  it("is a Captain's unread answer once its crew is done", () => {
    expect(needy(captain)).toBe(true);
    expect(needy(captain, [busy])).toBe(false);
    expect(needy({ ...captain, rev: 0 })).toBe(false);
    expect(needsOwner(captain, [], "captain", NOW)).toBe(false);
  });

  it("is never a child's finished work, which its Captain reads", () => {
    expect(needy(finished("thread", "session", "captain"))).toBe(false);
    expect(needy(finished("scout", "subagent", "thread"))).toBe(false);
  });

  it("is a question in any tier until it is answered", () => {
    const question = {
      ...row("child", "session", "captain", 0),
      ui: Ui.cases.waiting.make({ question: "Which width?" }),
    };

    expect(needy(question)).toBe(true);
    expect(needsOwner(question, [], "child", NOW)).toBe(true);
  });

  it("is a child's failure only when nobody but the owner can clear it", () => {
    expect(needy(failing("run", "captain"))).toBe(false);
    expect(needy(failing("sign_in", "captain"))).toBe(true);
    expect(needy(failing("blocked", "captain"))).toBe(true);
    expect(needy(failing("run", null))).toBe(true);
  });
});
