import { describe, expect, it } from "vitest";
import { Ui } from "../session/state.ts";
import {
  captainsOf,
  childrenOf,
  crewOf,
  groups,
  ORPHANED_AFTER,
  orphaned,
  settledRoots,
  subagentsOf,
  threadsOf,
} from "./list.ts";
import type { Row, SessionKind } from "./home.ts";

const NOW = 1_800_000_000_000;

const row = (ui: Ui, rev: number, age: number) =>
  ({
    id: "orphan-1",
    repo: "acme/web",
    prompt: "Fix the flaky test",
    title: null,
    rev,
    ui,
    updated: NOW - age,
  }) satisfies Row;

describe("orphaned", () => {
  it("marks a new row that no publish reached within the window", () => {
    expect(orphaned(row(Ui.cases.new.make({}), 0, ORPHANED_AFTER + 1), NOW)).toBe(true);
  });

  it("leaves a young new row, a published row, and a running row alone", () => {
    expect(orphaned(row(Ui.cases.new.make({}), 0, ORPHANED_AFTER - 1), NOW)).toBe(false);
    expect(orphaned(row(Ui.cases.new.make({}), 1, ORPHANED_AFTER + 1), NOW)).toBe(false);
    expect(orphaned(row(Ui.cases.running_turn.make({}), 0, ORPHANED_AFTER + 1), NOW)).toBe(false);
  });
});

const tier = (id: string, kind: SessionKind, parent: string | null, age: number) =>
  ({
    ...row(Ui.cases.ready.make({}), 1, age),
    id,
    kind,
    parent,
    settled: false,
    title: id,
  }) satisfies Row;

const gone = (held: Row) => ({ ...held, ui: Ui.cases.deleted.make({}) }) satisfies Row;

const settle = (held: Row) => ({ ...held, settled: true }) satisfies Row;

const rows = [
  tier("captain", "captain", null, 50),
  tier("captain-newer", "captain", null, 10),
  settle(tier("captain-settled", "captain", null, 5)),
  gone(tier("captain-deleted", "captain", null, 1)),
  tier("standalone", "session", null, 40),
  tier("standalone-sub", "subagent", "standalone", 39),
  tier("thread-a", "session", "captain", 30),
  tier("thread-b", "session", "captain", 20),
  gone(tier("thread-gone", "session", "captain", 2)),
  tier("scout", "subagent", "captain", 25),
  tier("worker-a1", "subagent", "thread-a", 12),
  tier("worker-a2", "subagent", "thread-a", 11),
  gone(tier("worker-gone", "subagent", "thread-b", 3)),
] satisfies ReadonlyArray<Row>;

const crew: ReadonlyMap<string, Row> = new Map(rows.map((each) => [each.id, each]));

const ids = (found: ReadonlyArray<Row>) => found.map((each) => each.id);

describe("the Captain, Thread and Subagent tiers", () => {
  it("lists active captains, newest first", () => {
    expect(ids(captainsOf(crew))).toStrictEqual(["captain-newer", "captain"]);
  });

  it("splits a captain's direct children into threads and subagents", () => {
    expect(ids(threadsOf(crew, "captain"))).toStrictEqual(["thread-b", "thread-a"]);
    expect(ids(subagentsOf(crew, "captain"))).toStrictEqual(["scout"]);
    expect(ids(subagentsOf(crew, "thread-a"))).toStrictEqual(["worker-a2", "worker-a1"]);
    expect(threadsOf(crew, "thread-a")).toStrictEqual([]);
    expect(ids(childrenOf(crew, "captain"))).toStrictEqual(["thread-b", "scout", "thread-a"]);
  });

  it("collects a captain's whole crew, each thread followed by its own subagents", () => {
    expect(ids(crewOf(crew, "captain"))).toStrictEqual([
      "thread-b",
      "scout",
      "thread-a",
      "worker-a2",
      "worker-a1",
    ]);
    expect(ids(crewOf(crew, "thread-a"))).toStrictEqual(["worker-a2", "worker-a1"]);
    expect(ids(crewOf(crew, "standalone"))).toStrictEqual(["standalone-sub"]);
    expect(crewOf(crew, "captain-newer")).toStrictEqual([]);
  });

  it("keeps a live subagent whose thread was deleted in the captain's crew", () => {
    const left = new Map(crew).set("left", tier("left", "subagent", "thread-gone", 1));

    expect(ids(crewOf(left, "captain"))).toContain("left");
    expect(ids(crewOf(left, "captain"))).not.toContain("thread-gone");
  });

  it("keeps captain-owned threads out of the repo groups and the settled roots", () => {
    const shown = groups(crew, []).flatMap((group) => ids(group.rows));

    expect(shown).toContain("captain");
    expect(shown).toContain("standalone");
    expect(shown).not.toContain("thread-a");
    expect(shown).not.toContain("scout");

    const settled = new Map(crew).set(
      "thread-a",
      settle(tier("thread-a", "session", "captain", 30)),
    );

    expect(ids(settledRoots(settled))).toStrictEqual(["captain-settled"]);
  });
});
