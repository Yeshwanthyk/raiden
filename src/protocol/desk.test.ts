import { describe, expect, it } from "vitest";
import { Ui } from "../session/state.ts";
import { askKey, asksOf, audit, guidanceText, queueOf, workingOf } from "./desk.ts";
import type { DeskEvent } from "./desk.ts";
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

describe("queueOf", () => {
  const rows = rowsOf([
    row("a", "session", null, waiting("A?", "a1"), NOW - 30),
    row("b", "session", null, waiting("B?", "b1"), NOW - 20),
    row("c", "session", null, waiting("C?", "c1"), NOW - 10),
  ]);

  const asks = asksOf(rows);

  it("moves cards set aside to the back in the order they were set aside", () => {
    const later = ["b:b1", "a:a1"];

    expect(asks.map(askKey)).toEqual(["a:a1", "b:b1", "c:c1"]);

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
