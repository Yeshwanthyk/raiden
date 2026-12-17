import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { Ui } from "../session/state.ts";
import { BOX_EVENTS, fromOwner, PARENT_TAG, SHIP_TAG, transcript } from "./conversation.ts";
import { BoxRow } from "./box.ts";
import { decodeListFrame } from "./client.ts";
import {
  boxesFor,
  captainSubtitle,
  captainsOf,
  childrenOf,
  crewOf,
  crewSpend,
  spentLabel,
  tokensLabel,
  foldList,
  initialList,
  sidebarBoxes,
  retainOrder,
  groups,
  initialRows,
  merge,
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

describe("retainOrder", () => {
  it("keeps live payloads in place, drops removed rows and inserts newcomers together", () => {
    const rank = new Map([
      ["a", 0],
      ["gone", 1],
      ["b", 2],
    ]);

    const items = [
      { id: "b", rev: 5 },
      { id: "c", rev: 1 },
      { id: "d", rev: 1 },
      { id: "a", rev: 3 },
    ];

    expect(retainOrder(items, rank, (item) => item.id)).toEqual([
      items[1],
      items[2],
      items[3],
      items[0],
    ]);
    expect(retainOrder(items, rank, (item) => item.id, "last")).toEqual([
      items[3],
      items[0],
      items[1],
      items[2],
    ]);
  });
});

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

const held = {
  ...row(Ui.cases.ready.make({}), 3, 10),
  title: "Ahab",
  summary: "Shipped the sidebar",
  avatar: "wolf",
} satisfies Row;

const merged = (from: Row, next: Row) => merge(new Map([[from.id, from]]), next).get(next.id);

describe("merge", () => {
  it("builds a listing with the same defaults and revision rules as streamed rows", () => {
    const listing = [
      ...rows,
      held,
      { ...held, rev: 1, title: "Stale" },
      { ...held, rev: 4, title: null },
    ];

    expect(initialRows(listing)).toStrictEqual(listing.reduce(merge, new Map<string, Row>()));
  });

  it("indexes an updated crew independently from its previous snapshot", () => {
    const before = initialRows(rows);
    const original = ids(crewOf(before, "captain"));
    const after = merge(before, tier("new", "session", "captain", 0));

    expect(ids(crewOf(after, "captain"))).toEqual(["new", ...original]);
    expect(ids(crewOf(before, "captain"))).toEqual(original);
  });

  it("keeps the title, summary and avatar a published row leaves out", () => {
    const published = row(Ui.cases.running_turn.make({}), 4, 0);

    expect(merged(held, published)).toMatchObject({
      rev: 4,
      title: "Ahab",
      summary: "Shipped the sidebar",
      avatar: "wolf",
    });
  });

  it("applies a rename and a new portrait at the same rev", () => {
    const renamed = { ...held, title: "Ishmael", avatar: "owl" } satisfies Row;

    expect(merged(held, renamed)).toMatchObject({ rev: 3, title: "Ishmael", avatar: "owl" });
  });

  it("applies a summary and a reset portrait at the same rev", () => {
    expect(merged(held, { ...held, summary: "Next", avatar: null })).toMatchObject({
      summary: "Next",
      avatar: null,
    });
  });

  it("returns the same rows for an older rev and for an unchanged row", () => {
    const rows = new Map([[held.id, held]]);

    expect(merge(rows, { ...held, rev: 2, title: "Stale" })).toBe(rows);
    expect(merge(rows, { ...held })).toBe(rows);
  });
});

describe("captainSubtitle", () => {
  const captain = {
    ...tier("captain", "captain", null, 50),
    prompt: "## Fix   the list\nthen ship",
  };

  it("accepts and clears Home activity at the same session revision", () => {
    const held = merge(new Map(), captain);
    const updated = merge(held, { ...captain, activity: "Testing the sidebar" });
    expect(updated.get(captain.id)?.activity).toBe("Testing the sidebar");
    expect(merge(updated, captain)).toBe(updated);
    expect(merge(updated, { ...captain, activity: null }).get(captain.id)?.activity).toBeNull();
  });

  it("prefers the summary", () => {
    expect(captainSubtitle({ ...captain, summary: "  Shipped it  " }, rows)).toBe("Shipped it");
  });

  it("unwraps a leading bold label and preserves literal stars in the preview", () => {
    const summary = "**Update** Match src/**/*.ts";

    expect(captainSubtitle({ ...captain, summary }, rows)).toBe("Update Match src/**/*.ts");
  });

  it("falls back to its newest live titled thread", () => {
    expect(captainSubtitle(captain, rows)).toBe("thread-b");
    expect(
      captainSubtitle(captain, [
        settle(tier("thread-settled", "session", "captain", 1)),
        gone(tier("thread-deleted", "session", "captain", 2)),
        { ...tier("thread-untitled", "session", "captain", 3), title: null },
        tier("scout", "subagent", "captain", 4),
        tier("elsewhere", "session", "captain-newer", 5),
        tier("thread-a", "session", "captain", 30),
      ]),
    ).toBe("thread-a");
  });

  it("falls back to its first prompt without Markdown marks", () => {
    expect(captainSubtitle(captain, [])).toBe("Fix the list");
    expect(captainSubtitle({ ...captain, prompt: "" }, [])).toBe("");
  });
});

const said = (kind: "pi.user" | "pi.assistant" | typeof BOX_EVENTS, text: string) =>
  Option.match(
    transcript({
      entries: [{ id: 1, kind, model: [{ role: "user", content: [{ type: "text", text }] }] }],
      docs: {},
    }),
    {
      onNone: () => [],
      onSome: (model) => model.lines.map((line) => ({ text: line.text, origin: line.origin })),
    },
  );

describe("the parent marker", () => {
  it("is stripped from a parent's message and sets its origin", () => {
    expect(said("pi.user", `${PARENT_TAG}Fix the list\nthen ship`)).toStrictEqual([
      { text: "Fix the list\nthen ship", origin: "parent" },
    ]);
    expect(said("pi.user", "<raiden-parent/>Fix the list")).toStrictEqual([
      { text: "Fix the list", origin: "parent" },
    ]);
  });

  it("shortens raiden's own ask for the pull request", () => {
    expect(said("pi.user", `${SHIP_TAG}Write it.\n\ndiff --git a/a b/a`)).toStrictEqual([
      { text: "Write the pull request", origin: "ship" },
    ]);
  });

  it("leaves an owner's message alone", () => {
    expect(said("pi.user", "Fix the list")).toStrictEqual([
      { text: "Fix the list", origin: "user" },
    ]);
    expect(said("pi.user", "What is <raiden-parent/>?")).toStrictEqual([
      { text: "What is <raiden-parent/>?", origin: "user" },
    ]);
  });

  it("is not read from a Box's events, which keep their own origin", () => {
    expect(said(BOX_EVENTS, `${PARENT_TAG}Fix the list`)).toStrictEqual([
      { text: "Fix the list", origin: "box" },
    ]);
  });

  it("is not read from an answer", () => {
    expect(said("pi.assistant", `${PARENT_TAG}Done`)).toStrictEqual([
      { text: `${PARENT_TAG}Done`, origin: undefined },
    ]);
  });

  it("never lets generated owner text read as parent, with or without file blocks or tags", () => {
    const fileTag = `<raiden-file kind="image" file="${"0".repeat(32)}" type="image/png" name="a.png"/>`;

    const appended = `<raiden-files>\n${fileTag}\n</raiden-files>`;

    const pieces = [
      "",
      " ",
      "\n",
      "<raiden-files>",
      "<raiden-files></raiden-files>",
      "<raiden-files>note</raiden-files>\n",
      `${fileTag}\n`,
      "<raiden-parent/>",
      PARENT_TAG,
      SHIP_TAG,
      "<raiden-ship/>",
      "<raiden-pa",
      "rent/>\n",
      "hi",
    ];

    for (const head of pieces) {
      for (const middle of pieces) {
        for (const tail of ["", PARENT_TAG, SHIP_TAG, "rent/>\nhi", "hi"]) {
          const text = `${head}${middle}${tail}`;

          const written = fromOwner(text);

          for (const candidate of [written, `${written.trim()}\n\n${appended}`]) {
            for (const line of said("pi.user", candidate)) {
              expect(line.origin).toBe("user");
            }
          }
        }
      }
    }
  });
});

const boxFields = {
  id: "box_old",
  repo: "acme/one",
  name: "board",
  description: "",
  setup: "",
  command: "",
  port: 5173,
  updated: NOW,
};

const box = (id: string, name: string, repo: string, projects: ReadonlyArray<string>) =>
  ({ ...boxFields, id, name, kind: "container", repo, guide: "", projects }) satisfies BoxRow;

describe("Boxes", () => {
  it("orders sidebar Boxes by project and name and drops removed Boxes", () => {
    const rows = [
      box("box_b", "a", "org/two", []),
      box("box_c", "z", "org/one", []),
      box("box_a", "a", "org/one", ["org/two"]),
    ];

    const before = new Map(rows.map((row) => [row.id, row]));

    const after = foldList(
      { rows: new Map(), projects: [], boxes: before },
      Option.getOrThrow(decodeListFrame('{"_tag":"boxRemoved","id":"box_a"}')),
    );

    expect(sidebarBoxes(before).map((row) => row.id)).toStrictEqual(["box_a", "box_c", "box_b"]);
    expect(sidebarBoxes(after.boxes).map((row) => row.id)).toStrictEqual(["box_c", "box_b"]);
  });

  it("decodes a Box row with guide and projects, and refuses ones out of bounds", () => {
    const decode = Schema.decodeUnknownOption(BoxRow);

    const held = {
      ...boxFields,
      kind: "container",
      guide: "g".repeat(2000),
      projects: ["acme/two"],
    };

    const frame = Option.getOrThrow(
      decodeListFrame(`{"_tag":"box","box":${JSON.stringify(held)}}`),
    );

    expect(
      boxesFor(foldList(initialList({ sessions: [], projects: [] }), frame).boxes, "acme/one"),
    ).toStrictEqual([held]);
    expect(Option.isNone(decode({ ...held, guide: "g".repeat(2001) }))).toBe(true);
    expect(Option.isNone(decode({ ...held, projects: ["not a repo"] }))).toBe(true);
  });

  it("lists a project's own Boxes and the ones shared with it, by name", () => {
    const boxes = new Map(
      [
        box("box_c", "tracker", "acme/two", []),
        box("box_a", "mistakes", "acme/one", ["acme/two"]),
        box("box_b", "board", "acme/one", ["acme/three"]),
      ].map((each) => [each.id, each]),
    );

    const names = (repo: string) => boxesFor(boxes, repo).map((each) => each.name);

    expect(names("acme/two")).toStrictEqual(["mistakes", "tracker"]);
    expect(names("acme/one")).toStrictEqual(["board", "mistakes"]);
    expect(names("acme/three")).toStrictEqual(["board"]);
    expect(names("Acme/TWO")).toStrictEqual(["mistakes", "tracker"]);
    expect(names("acme/four")).toStrictEqual([]);
  });
});

describe("crew spend", () => {
  it("includes the captain and historical descendants of any depth", () => {
    const spend = { dollars: 0.25, tokens: 10, estimated: false };

    const rows = [
      { ...tier("captain", "captain", null, 1), spend },
      settle({ ...tier("thread", "session", "captain", 1), spend }),
      gone({ ...tier("scout", "subagent", "thread", 1), spend }),
      { ...tier("nested", "subagent", "scout", 1), spend: { ...spend, estimated: true } },
      { ...tier("other", "captain", null, 1), spend },
    ];

    expect(crewSpend(new Map(rows.map((row) => [row.id, row])), "captain")).toEqual({
      dollars: 1,
      tokens: 40,
      estimated: true,
    });
  });

  it("has no total when the crew has no recorded usage", () => {
    expect(crewSpend(crew, "captain")).toBeNull();
  });

  it.each([
    [0, false, "$0.00"],
    [0.004, false, "<$0.01"],
    [0.004, true, "~<$0.01"],
    [0.005, false, "$0.01"],
    [0.12, true, "~$0.12"],
    [9.99, false, "$9.99"],
    [10, false, "$10"],
    [42.6, true, "~$43"],
  ])("formats %s with estimated %s as %s", (dollars, estimated, label) => {
    expect(spentLabel({ dollars, estimated, tokens: 0 })).toBe(label);
  });

  it.each([
    [0, "0"],
    [42, "42"],
    [700, "0.7K"],
    [999, "1K"],
    [48_200, "48.2K"],
    [420_000, "420K"],
    [999_500, "1M"],
    [15_254_436, "15.3M"],
    [1_200_000_000, "1.2B"],
    [1_500_000_000_000, "1.5T"],
  ])("formats %s tokens as %s", (tokens, label) => {
    expect(tokensLabel(tokens)).toBe(label);
  });
});

it("keeps the waiting count on old Desk frames and clears it on the last review", () => {
  const start = initialList({ sessions: [], projects: [], reviews: 2 });
  expect(start.reviews).toBe(2);
  const old = Option.getOrThrow(decodeListFrame('{"_tag":"desk"}'));
  expect(foldList(start, old)).toBe(start);
  const cleared = Option.getOrThrow(decodeListFrame('{"_tag":"desk","reviews":0}'));
  expect(foldList(start, cleared).reviews).toBe(0);
});
