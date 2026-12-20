import { describe, expect, it } from "vitest";
import type { Schema } from "effect";
import { sha256 } from "../core/sha256.ts";
import type { Automation } from "../protocol/automation.ts";
import { conditionOf, historyOf } from "./source-condition.ts";

const at = "2026-12-25T09:00:00.000Z";
const deadline = Date.parse(at);
const before = deadline - 1;

const ruleFor = (when: NonNullable<Automation["when"]>) =>
  ({
    id: "watch",
    revision: 1,
    target: "inbox",
    name: "Watch one source",
    prompt: "Notify when the condition holds",
    days: "daily",
    weekday: 1,
    time: "09:00",
    zone: "UTC",
    choice: { provider: "bedrock", model: "openai.gpt-oss-20b-1:0", effort: "high" },
    creator: null,
    editor: null,
    private: true,
    next: null,
    failures: 0,
    when,
  }) satisfies Automation;

const observed = async (original: string) => ({ original, fingerprint: await sha256(original) });
const json = (snapshot: Schema.Json) => observed(JSON.stringify(snapshot));

const followUp = ruleFor({ at, condition: "unchanged" });
const thread = { id: "thread-a", messages: [{ id: "sent-a", labelIds: ["SENT"] }] };

const threadWithCompletenessClaim = { ...thread, complete: true };

const assignment = ruleFor({
  intervalMinutes: 5,
  condition: "matches",
  field: "issue.assignee.id",
  equals: "me",
});

const checks = ruleFor({
  intervalMinutes: 5,
  condition: "matches",
  field: "requiredChecks.conclusion",
  equals: "success",
});

describe("source conditions", () => {
  it("baselines a changed watch and compares exact snapshot fingerprints, including plain text", async () => {
    const rule = ruleFor({ intervalMinutes: 5 });
    const first = await observed("CI summary: pending");
    const second = await observed("CI summary: success");

    expect(conditionOf(rule, first, null, before)).toBe("baseline");
    expect(conditionOf(rule, first, first.fingerprint, before)).toBe("quiet");
    expect(conditionOf(rule, second, first.fingerprint, before)).toBe("deliver");
    expect(conditionOf(rule, await observed("  "), first.fingerprint, before)).toBe("unknown");
  });

  it("delivers a Gmail follow-up only with matching complete reads before and at the deadline", async () => {
    const armed = await json(threadWithCompletenessClaim);
    const fresh = await json(threadWithCompletenessClaim);

    expect(conditionOf(followUp, armed, null, before)).toBe("baseline");
    expect(conditionOf(followUp, fresh, armed.fingerprint, before)).toBe("quiet");
    expect(conditionOf(followUp, fresh, armed.fingerprint, deadline)).toBe("deliver");
    expect(conditionOf(followUp, fresh, armed.fingerprint, deadline + 1)).toBe("deliver");
    expect(conditionOf(followUp, fresh, null, deadline)).toBe("unknown");
  });

  it("disarms when a complete Gmail thread read includes an early reply or a sent follow-up", async () => {
    const armed = await json(threadWithCompletenessClaim);

    for (const labels of [["INBOX"], ["SENT"]]) {
      const reply = await json({
        ...threadWithCompletenessClaim,
        messages: [...thread.messages, { id: "reply-a", labelIds: labels }],
      });

      expect(conditionOf(followUp, reply, armed.fingerprint, before)).toBe("disarm");
      expect(conditionOf(followUp, reply, armed.fingerprint, deadline)).toBe("disarm");
    }
  });

  it.each([
    ["a thread with no completeness claim", JSON.stringify(thread)],
    ["an explicitly incomplete thread", JSON.stringify({ ...thread, complete: false })],
    [
      "a partial page claiming completeness",
      JSON.stringify({ ...threadWithCompletenessClaim, nextPageToken: "page-2" }),
    ],
    ["a truncated read", JSON.stringify({ ...threadWithCompletenessClaim, truncated: true })],
    ["a stale read", JSON.stringify({ ...threadWithCompletenessClaim, stale: true })],
    ["an empty search result", "[]"],
    ["a permission error", "403 forbidden"],
    ["a malformed result", '{"complete":true,'],
  ])("does not infer no Gmail reply from %s", async (_, original) => {
    const incomplete = await observed(original);
    const armed = await json(threadWithCompletenessClaim);

    expect(conditionOf(followUp, incomplete, null, before)).toBe("unknown");
    expect(conditionOf(followUp, incomplete, armed.fingerprint, deadline)).toBe("unknown");
  });

  it("delivers the first matching Linear assignment and suppresses a duplicate snapshot", async () => {
    const unassigned = await json({ issue: { id: "issue-a", assignee: { id: "other" } } });
    const assigned = await json({ issue: { id: "issue-a", assignee: { id: "me" } } });

    expect(conditionOf(assignment, unassigned, null, before)).toBe("quiet");
    expect(conditionOf(assignment, assigned, null, before)).toBe("deliver");
    expect(conditionOf(assignment, assigned, unassigned.fingerprint, before)).toBe("deliver");
    expect(conditionOf(assignment, assigned, assigned.fingerprint, before)).toBe("quiet");
  });

  it("cannot detect a Linear assignment that reverted between identical snapshots", async () => {
    const unassigned = await json({ issue: { id: "issue-a", assignee: { id: "other" } } });

    expect(conditionOf(assignment, unassigned, unassigned.fingerprint, deadline)).toBe("quiet");
  });

  it("evaluates an explicit latest-head CI aggregate, not a lone passing check", async () => {
    const single = await json({ head: "sha-a", checkRun: { conclusion: "success" } });
    const pending = await json({ head: "sha-a", requiredChecks: { conclusion: "pending" } });
    const passed = await json({ head: "sha-a", requiredChecks: { conclusion: "success" } });

    expect(conditionOf(checks, single, null, before)).toBe("unknown");
    expect(conditionOf(checks, pending, null, before)).toBe("quiet");
    expect(conditionOf(checks, passed, null, before)).toBe("deliver");
  });

  it("matches own dotted object fields without coercing numbers or following inherited fields", async () => {
    const count = await json({ requiredChecks: { passed: 1 } });
    const numeric = ruleFor({ condition: "matches", field: "requiredChecks.passed", equals: "1" });

    const inherited = ruleFor({
      condition: "matches",
      field: "requiredChecks.toString",
      equals: "[object Object]",
    });

    expect(conditionOf(numeric, count, null, before)).toBe("quiet");
    expect(conditionOf(inherited, count, null, before)).toBe("unknown");
  });
});

const historyPage = (
  from: number,
  through: number,
  items: ReadonlyArray<{ id: string; title: string; at: number }>,
  extra: Record<string, Schema.Json> = {},
) =>
  JSON.stringify({
    complete: true,
    from,
    through,
    items,
    ...extra,
  });

describe("history conditions", () => {
  const start = deadline - 60_000;
  const secret = "Do not save this occurrence title";
  const occurrence = (id: string, at: number, title = secret) => ({ id, title, at });
  const page = historyPage;

  const each = ruleFor({ require: "each", condition: "changed" });
  const absence = ruleFor({ at, require: "absence", condition: "unchanged" });

  it("baselines each occurrences and delivers unseen IDs once across overlapping windows", () => {
    const first = page(start, start + 1000, [occurrence("a", start + 600)]);
    const armed = historyOf(each, first, null, start + 2000);

    expect(armed.verdict).toBe("baseline");
    expect(armed.items).toEqual([]);
    expect(armed.checkpoint).not.toContain(secret);

    const next = page(start + 500, start + 2000, [
      occurrence("a", start + 600),
      occurrence("b", start + 1500, "New occurrence"),
    ]);

    const delivered = historyOf(each, next, armed.checkpoint, start + 3000);

    expect(delivered.verdict).toBe("deliver");
    expect(delivered.items).toEqual([{ id: "b", title: "New occurrence" }]);
    expect(delivered.checkpoint).not.toContain(secret);
    expect(delivered.checkpoint).not.toContain("New occurrence");

    expect(historyOf(each, next, delivered.checkpoint, start + 4000)).toMatchObject({
      verdict: "quiet",
      items: [],
    });

    const old = page(start, start + 2000, [occurrence("a", start + 600)]);

    expect(historyOf(each, old, delivered.checkpoint, start + 5000).verdict).toBe("quiet");
  });

  it("rejects incomplete, paged, stale or incoherent history reads and bad checkpoints", () => {
    const armed = historyOf(
      each,
      page(start, start + 1000, [occurrence("a", start)]),
      null,
      start + 2000,
    );

    const now = start + 2000;

    const cases: Array<[Schema.Json, number]> = [
      [{ from: start, through: start + 1000, items: [] }, now],
      [{ complete: false, from: start, through: start + 1000, items: [] }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], partial: true }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], truncated: true }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], stale: true }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], fresh: false }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], hasMore: true }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], nextCursor: "x" }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], nextPageToken: "x" }, now],
      [{ complete: true, from: start, through: start + 1000, items: [], paged: true }, now],
      [
        {
          complete: true,
          from: start,
          through: start + 1000,
          items: [],
          pageInfo: { hasNextPage: true },
        },
        now,
      ],
      [
        {
          complete: true,
          from: start,
          through: start + 1000,
          items: [occurrence("a", start), occurrence("a", start + 1)],
        },
        now,
      ],
      [
        {
          complete: true,
          from: start,
          through: start + 1000,
          items: [occurrence("a", start - 1)],
        },
        now,
      ],
      [
        {
          complete: true,
          from: start,
          through: start + 1000,
          items: Array.from({ length: 101 }, (_, index) => occurrence("item-" + index, start)),
        },
        now,
      ],
      [{ complete: true, from: start + 10, through: start, items: [] }, now],
      [{ complete: true, from: start, through: now + 1, items: [] }, now],
    ];

    for (const [snapshot, clock] of cases) {
      const result = historyOf(each, JSON.stringify(snapshot), armed.checkpoint, clock);

      expect(result).toEqual({
        verdict: "unknown",
        checkpoint: armed.checkpoint,
        items: [],
      });
    }

    expect(historyOf(each, page(start, start + 1000, []), "bad", now).verdict).toBe("unknown");
    expect(historyOf(each, "{", null, now).verdict).toBe("unknown");
    expect(
      historyOf(
        ruleFor({ require: "latest", condition: "changed" }),
        page(start, start + 1000, []),
        null,
        now,
      ).verdict,
    ).toBe("unknown");
  });

  it("rejects history gaps and rollbacks while preserving seen IDs across an expanded overlap", () => {
    const armed = historyOf(
      each,
      page(start, start + 1000, [occurrence("a", start)]),
      null,
      start + 2000,
    );

    expect(
      historyOf(each, page(start + 1001, start + 1500, []), armed.checkpoint, start + 3000).verdict,
    ).toBe("unknown");
    expect(
      historyOf(each, page(start - 100, start + 999, []), armed.checkpoint, start + 3000).verdict,
    ).toBe("unknown");

    const expanded = historyOf(
      each,
      page(start - 100, start + 1500, [occurrence("a", start), occurrence("c", start + 1400)]),
      armed.checkpoint,
      start + 3000,
    );

    expect(expanded.verdict).toBe("deliver");
    expect(expanded.items).toEqual([{ id: "c", title: secret }]);
  });

  it("ignores older backfill for each and absence and bounds the saved IDs", () => {
    for (const rule of [each, absence]) {
      const initial = historyOf(
        rule,
        page(start, start + 1, [occurrence("original", start)]),
        null,
        start + 2,
      );

      const rolled = historyOf(rule, page(start + 1, start + 2, []), initial.checkpoint, start + 3);
      expect(rolled.checkpoint).not.toContain("original");

      const wider = page(start - 10, start + 3, [
        occurrence("older", start - 10),
        occurrence("original", start),
      ]);

      expect(historyOf(rule, wider, rolled.checkpoint, start + 4).verdict).toBe("quiet");
    }
  });

  it("arms absence before the deadline, delivers only with deadline coverage, and disarms on new occurrences", () => {
    const current = occurrence("a", deadline - 10_000);

    const armed = historyOf(
      absence,
      page(start, deadline - 5000, [current]),
      null,
      deadline - 4000,
    );

    expect(armed.verdict).toBe("baseline");
    expect(armed.checkpoint).not.toContain(secret);
    expect(
      historyOf(
        absence,
        page(deadline - 15_000, deadline - 1000, [current]),
        armed.checkpoint,
        deadline - 500,
      ).verdict,
    ).toBe("quiet");
    expect(
      historyOf(
        absence,
        page(deadline - 12_000, deadline - 1, [current]),
        armed.checkpoint,
        deadline,
      ).verdict,
    ).toBe("quiet");
    expect(
      historyOf(absence, page(deadline - 12_000, deadline, [current]), armed.checkpoint, deadline)
        .verdict,
    ).toBe("deliver");

    const newOccurrence = historyOf(
      absence,
      page(deadline - 12_000, deadline, [current, occurrence("b", deadline - 1, "Early reply")]),
      armed.checkpoint,
      deadline,
    );

    expect(newOccurrence.verdict).toBe("disarm");
    expect(newOccurrence.items).toEqual([]);
    expect(historyOf(absence, page(deadline - 1000, deadline, []), null, deadline).verdict).toBe(
      "unknown",
    );
    expect(
      historyOf(
        ruleFor({ at: "not a date", require: "absence", condition: "unchanged" }),
        page(deadline - 1000, deadline, []),
        null,
        deadline,
      ).verdict,
    ).toBe("unknown");
  });
});
