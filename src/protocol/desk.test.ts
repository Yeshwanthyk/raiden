import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Ui } from "../session/state.ts";
import {
  asksOf,
  audit,
  blockersOf,
  feedOf,
  guidanceText,
  queueOf,
  readingFeed,
  trackShown,
  workingOf,
} from "./desk.ts";
import type { Brief, DeskEvent, Track } from "./desk.ts";
import type { Row, SessionKind } from "./home.ts";
import { merge } from "./list.ts";

const NOW = 1_800_000_000_000;

const row = (
  id: string,
  kind: SessionKind,
  parent: string | null,
  ui: Ui,
  updated: number,
  settled = false,
) =>
  ({
    id,
    repo: "acme/web",
    prompt: id,
    title: id,
    rev: 1,
    ui,
    updated,
    kind,
    parent,
    settled,
  }) satisfies Row;

const waiting = (question: string, call: string) =>
  Ui.cases.waiting.make({ question, call, options: [{ label: "Yes" }, { label: "No" }] });

const failed = (cause: typeof Ui.cases.error.Type.cause) =>
  Ui.cases.error.make({ cause, detail: "Interrupted" });

const rowsOf = (rows: ReadonlyArray<Row>) => rows.reduce(merge, new Map<string, Row>());

describe("asksOf", () => {
  const captain = row("cap", "captain", null, Ui.cases.running_turn.make({}), NOW - 50);

  const thread = row("thread", "session", "cap", waiting("Ship it?", "c-2"), NOW - 10);

  const kid = row("kid", "subagent", "thread", waiting("Mock the timer?", "c-1"), NOW - 30);

  it("queues every waiting session oldest first, with its chain up to the Captain", () => {
    const asks = asksOf(rowsOf([captain, thread, kid]));

    expect(asks.map((ask) => ask.question)).toEqual(["Mock the timer?", "Ship it?"]);
    expect(asks[0]?.chain.map((each) => each.id)).toEqual(["cap", "thread", "kid"]);
    expect(asks[0]?.call).toBe("c-1");
    expect(asks[0]?.options.map((option) => option.label)).toEqual(["Yes", "No"]);
  });

  it("drops asks resting under a settled ancestor", () => {
    const rested = row("cap", "captain", null, Ui.cases.settled.make({}), NOW - 50, true);

    expect(asksOf(rowsOf([rested, thread, kid]))).toEqual([]);
  });

  it("keeps a second ask from the same crew instead of replacing the first", () => {
    const other = row("other", "session", "cap", waiting("Which DB?", "c-3"), NOW - 5);

    expect(asksOf(rowsOf([captain, thread, kid, other]))).toHaveLength(3);
  });
});

describe("blockersOf", () => {
  it("counts owner questions and recoverable failures, not work for the parent or settled crews", () => {
    const rows = rowsOf([
      row("question", "session", null, waiting("Ship?", "ship"), NOW - 10),
      row("clone", "session", "question", failed("clone"), NOW - 4),
      row("root", "session", null, failed("run"), NOW - 2),
      row("crew", "subagent", "question", failed("run"), NOW - 1),
      row("rest", "captain", null, Ui.cases.settled.make({}), NOW - 2, true),
      row("child", "session", "rest", failed("sign_in"), NOW),
    ]);

    expect(blockersOf(rows).map(({ id, kind }) => [id, kind])).toEqual([
      ["question:ship", "ask"],
      ["clone:failure:1", "failure"],
      ["root:failure:1", "failure"],
    ]);
  });
});

describe("queueOf", () => {
  const rows = rowsOf([
    row("a", "session", null, waiting("A?", "a1"), NOW - 30),
    row("b", "session", null, waiting("B?", "b1"), NOW - 20),
    row("c", "session", null, waiting("C?", "c1"), NOW - 10),
  ]);

  const asks = asksOf(rows);

  it("moves cards set aside to the back in the order they were set aside", () => {
    const later = ["b:b1", "a:a1"];

    expect(asks.map(({ id }) => id)).toEqual(["a:a1", "b:b1", "c:c1"]);

    expect(queueOf(asks, later).map((ask) => ask.question)).toEqual(["C?", "B?", "A?"]);
  });

  it("brings a card back when its asker asks something new", () => {
    const stale = ["a:a0"];

    expect(queueOf(asks, stale).map((ask) => ask.question)).toEqual(["A?", "B?", "C?"]);
  });
});

describe("workingOf", () => {
  it("lists running sessions newest first, skipping settled crews", () => {
    const rows = rowsOf([
      row("old", "session", null, Ui.cases.running_turn.make({}), NOW - 40),
      row("new", "session", null, Ui.cases.cloning.make({}), NOW - 10),
      row("idle", "session", null, Ui.cases.ready.make({}), NOW - 5),
      row("rest", "captain", null, Ui.cases.settled.make({}), NOW - 60, true),
      row("under", "session", "rest", Ui.cases.running_turn.make({}), NOW - 1),
    ]);

    expect(workingOf(rows).map((each) => each.id)).toEqual(["new", "old"]);
  });
});

const track = (session: string, key: string, status: Track["status"], at: number) =>
  ({
    id: `${session}/${key}`,
    session,
    key,
    title: key,
    status,
    steps: [],
    note: null,
    visual: null,
    at,
    dismissed: false,
  }) satisfies Track;

const brief = (tone: Brief["tone"], at: number) =>
  ({
    id: `a:${tone}`,
    session: "a",
    title: tone,
    body: "Details",
    tone,
    at,
    files: [],
    actions: [],
    html: null,
    visual: null,
    dismissed: false,
  }) satisfies Brief;

const priority = (post: Brief) =>
  post.tone === "review" || post.tone === "risk" ? post.at : NOW - post.at;

describe("feedOf", () => {
  const rows = rowsOf([
    row("a", "session", null, waiting("Proceed?", "ask"), NOW - 40),
    row("b", "session", null, failed("clone"), NOW - 30),
    row("c", "session", null, Ui.cases.running_turn.make({}), NOW - 20),
    row("d", "session", null, Ui.cases.running_turn.make({}), NOW - 10),
  ]);

  const view = {
    events: [],
    briefs: [
      brief("risk", NOW - 3),
      brief("progress", NOW),
      brief("review", NOW - 50),
      brief("done", NOW - 16),
    ],
    tracks: [track("c", "build", "working", NOW - 6), track("a", "check", "done", NOW - 24)],
  };

  it("keeps blockers and reviews ahead of updates and tracks, excluding routine work", () => {
    expect(feedOf(rows, view).map((item) => item.id)).toEqual([
      "a:ask",
      "b:failure:1",
      "a:review",
      "a:risk",
      "a:progress",
      "c/build",
      "a:done",
      "a/check",
    ]);
  });

  it("holds reading order while tracks change, items leave, and new posts arrive", () => {
    const held = feedOf(rows, view).map((item) => item.id);

    const next = feedOf(rows, {
      ...view,
      briefs: [...view.briefs, { ...brief("done", NOW), id: "new" }],
      tracks: [track("c", "build", "done", NOW + 1)],
    });

    const { feed, updates } = readingFeed(next, held, ["a:ask"]);
    expect(updates).toBe(1);
    expect(feed.map((item) => item.id)).toEqual([
      "b:failure:1",
      "a:review",
      "a:risk",
      "a:ask",
      "a:progress",
      "c/build",
      "a:done",
    ]);
    expect(feed.find((item) => item.id === "c/build")).toMatchObject({ shown: { kind: "done" } });
    expect(readingFeed(next, undefined, [])).toEqual({ feed: next, updates: 0 });
  });

  it("keeps working sessions out of the feed when their tracks are dismissed", () => {
    const hidden = {
      ...view,
      briefs: view.briefs.map((post) => ({ ...post, dismissed: true })),
      tracks: view.tracks.map((post) => ({ ...post, dismissed: true })),
    };

    expect(feedOf(rows, hidden).map((item) => item.id)).toEqual(["a:ask", "b:failure:1"]);
  });

  it("keeps every visible post exactly once and preserves priority through Later, dismiss and reload", () => {
    const move = fc.constantFrom("a:ask", "a:review", "a:risk", "reload", "dismiss", "undo");

    fc.assert(
      fc.property(fc.array(move, { maxLength: 32 }), (steps) => {
        let pending = ["a:ask", "b:failure:1", "a:review", "a:risk"];
        let later: Array<string> = [];
        let hidden = false;

        for (const step of steps) {
          if (step === "reload") {
            pending = ["a:ask", "b:failure:1", "a:review", "a:risk"];
            later = [];
          } else if (step === "dismiss" || step === "undo") {
            hidden = step === "dismiss";
          } else {
            pending = [...pending.filter((id) => id !== step), step];
            later = [...later.filter((id) => id !== step), step];
          }

          const briefs = view.briefs.map((post) => ({
            ...post,
            dismissed: hidden && post.tone === "review",
          }));

          const items = feedOf(rows, { ...view, briefs }, later);

          expect(items.map((item) => item.id)).toEqual([
            ...pending.filter((id) => !hidden || id !== "a:review"),
            "a:progress",
            "c/build",
            "a:done",
            "a/check",
          ]);
        }
      }),
      { numRuns: 250 },
    );
  });

  it("orders independently arriving posts by time inside their priority, including ties", () => {
    const entry = fc.record({
      tone: fc.constantFrom<Brief["tone"]>("review", "progress", "done", "risk"),
      at: fc.integer({ min: 0, max: 6 }),
      dismissed: fc.boolean(),
    });

    fc.assert(
      fc.property(fc.array(entry, { maxLength: 60 }), (entries) => {
        const briefs = entries.map(({ tone, at, dismissed }, i) => ({
          ...brief(tone, at),
          id: `a:${i}`,
          dismissed,
        }));

        const visible = briefs.filter((post) => !post.dismissed);

        expect(
          feedOf(new Map(), { briefs, tracks: [], events: [] }).map((item) => item.id),
        ).toEqual(visible.toSorted((a, b) => priority(a) - priority(b)).map((post) => post.id));
      }),
      { numRuns: 250 },
    );
  });

  it("moves deferred questions and reviews behind other decisions for this visit only", () => {
    const later = ["a:review", "a:old", "a:ask"];

    expect(
      feedOf(rows, view, later)
        .slice(0, 4)
        .map((item) => item.id),
    ).toEqual(["b:failure:1", "a:risk", "a:review", "a:ask"]);
    expect(feedOf(rows, view)[0]?.id).toBe("a:ask");
  });
});

describe("trackShown", () => {
  const open = track("s", "build", "working", NOW);

  const on = (ui: Ui) => row("s", "session", null, ui, NOW);

  it("reads an open card from its session's row instead of trusting the stored status", () => {
    expect(trackShown(open, on(Ui.cases.running_turn.make({}))).label).toBe("Working");
    expect(trackShown(open, on(waiting("Ship?", "c1"))).label).toBe("Needs you");
    expect(trackShown(open, on(Ui.cases.ready.make({}))).label).toBe("Paused");
    expect(trackShown(open, on(Ui.cases.error.make({ cause: "run", detail: "boom" }))).label).toBe(
      "Stopped: run failed",
    );
    expect(trackShown(open, on(Ui.cases.deleted.make({}))).kind).toBe("stopped");
    expect(trackShown(open, undefined).kind).toBe("stopped");
  });

  it("keeps a finished card finished whatever the row says", () => {
    const running = on(Ui.cases.running_turn.make({}));

    expect(trackShown(track("s", "a", "done", NOW), running).kind).toBe("done");
    expect(trackShown(track("s", "a", "failed", NOW), running).label).toBe("Didn't work");
  });
});

describe("working sessions", () => {
  it("counts each running session once while showing only explicit posts in the feed", () => {
    const rows = rowsOf([
      row("a", "session", null, Ui.cases.running_turn.make({}), NOW),
      row("b", "session", null, Ui.cases.running_turn.make({}), NOW),
      row("c", "session", null, Ui.cases.running_turn.make({}), NOW - 1),
    ]);

    const tracks = [
      track("a", "old", "working", NOW - 20),
      track("a", "new", "working", NOW - 10),
      track("b", "done", "done", NOW - 5),
      { ...track("b", "gone", "working", NOW), dismissed: true },
    ];

    expect(workingOf(rows).map((each) => each.id)).toEqual(["a", "b", "c"]);
    expect(feedOf(rows, { tracks, briefs: [], events: [] }).map((each) => each.id)).toEqual([
      "b/done",
      "a/new",
      "a/old",
    ]);
  });
});

const event = (
  seq: number,
  at: number,
  call: string,
  kind: DeskEvent["kind"],
  extra: Partial<Pick<DeskEvent, "by" | "verdict" | "text">> = {},
) =>
  ({
    seq,
    at,
    session: "s",
    call,
    kind,
    by: extra.by ?? null,
    verdict: extra.verdict ?? null,
    text: extra.text ?? null,
  }) satisfies DeskEvent;

describe("audit", () => {
  const events = [
    event(1, 0, "q1", "asked"),
    event(2, 60_000, "q1", "answered", { by: "desk" }),
    event(3, 70_000, "q2", "asked"),
    event(4, 80_000, "q3", "asked"),
    event(5, 90_000, "q2", "withdrawn", { text: "asked something newer" }),
    event(6, 100_000, "q2", "stale"),
    event(7, 380_000, "q3", "answered", { by: "captain" }),
    event(8, 390_000, "q3", "answered", { by: "chat" }),
    event(9, 400_000, "q4", "asked"),
    event(10, 410_000, "b1", "brief", { text: "Tests green" }),
    event(11, 420_000, "b1", "dismissed"),
    event(12, 430_000, "q1", "feedback", { verdict: "useful" }),
    event(13, 440_000, "q3", "feedback", { verdict: "noise", text: "decide this yourself" }),
  ];

  it("counts each ask once and credits the first answer", () => {
    const report = audit(events.toReversed());

    expect(report.asked).toBe(4);
    expect(report.answered).toEqual({ desk: 1, chat: 0, captain: 1 });
    expect(report.open).toBe(1);
    expect(report.withdrawn).toBe(1);
    expect(report.stale).toBe(1);
    expect(report.briefs).toBe(1);
    expect(report.dismissed).toBe(1);
    expect(report.useful).toBe(1);
    expect(report.noise).toBe(1);
    expect(report.p50).toBe(60_000);
    expect(report.p90).toBe(300_000);
    expect(report.noisy.map((each) => each.text)).toEqual(["decide this yourself"]);
  });

  it("reports nothing for an empty log", () => {
    const report = audit([]);

    expect(report.asked).toBe(0);
    expect(report.p50).toBeUndefined();
  });
});

describe("guidanceText", () => {
  it("is empty with no notes, so the prompt gains nothing", () => {
    expect(guidanceText([])).toBe("");
  });

  it("lists each noisy question with the owner's note", () => {
    expect(
      guidanceText([
        { question: "Mock the timer?", note: "" },
        { question: "Ship it?", note: "ship when green" },
      ]),
    ).toBe(
      [
        "The owner marked these past questions or briefs as ones they should not have been sent. Settle similar things yourself:",
        "- Mock the timer?",
        "- Ship it? (owner: ship when green)",
      ].join("\n"),
    );
  });
});
