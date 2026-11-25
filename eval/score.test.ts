import { mkdtemp, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { capture, child } from "../cli/client.ts";
import { answerTo } from "./answers.ts";
import { nextMove } from "./owner.ts";
import type { Scene } from "./owner.ts";
import { entriesOf, modelsOf, see, UNSEEN, usageOf } from "./recording.ts";
import type { Entry, OwnerMessage, Recording, Session } from "./recording.ts";
import { crowded } from "./run.ts";
import { MEASURES, score, totals } from "./score.ts";
import type { Measure } from "./score.ts";
import { taskNamed, tasks } from "./tasks.ts";
import { checkTree } from "./tree.ts";

const path = (name: string) => new URL(name, import.meta.url).pathname;

const results = (recording: Recording) => {
  const verdicts = score(recording);

  return Object.fromEntries(MEASURES.map((measure) => [measure, verdicts[measure].result]));
};

const line = (id: number, role: Entry["role"], from: Entry["from"], text: string) =>
  ({ id, at: id * 1000, sent: null, role, from, text, files: 0, tool: null }) satisfies Entry;

const call = (id: number, name: string, args: string, output = "") =>
  ({
    ...line(id, "tool", "none", ""),
    tool: { name, args, output, failed: false },
  }) satisfies Entry;

const KID = "sub_0123456789abcdef";

const QUOTES = (answerTo("six-fixes")?.quotes ?? []).join("\n");

const REPORT = `[thread Six fixes (${KID.slice(0, 10)})]\nDone. Checks pass.`;

const DIFF =
  "Index: crew/home.html\n--- crew/home.html\n+++ crew/home.html\n@@ -1 +1 @@\n-old line\n+<p>Run it anywhere.</p>\n";

const kid: Session = {
  id: KID,
  parent: "captain",
  kind: "session",
  whole: true,
  entries: [
    { ...line(1, "user", "parent", QUOTES), sent: 1000, files: 1 },
    call(2, "edit", "crew/home.html"),
    { ...line(3, "user", "parent", "One more."), sent: 2500, at: 3000 },
    call(4, "edit", "crew/settings.html"),
    call(5, "container", "cd crew && npm run check", "pass 6"),
    line(6, "assistant", "none", "Done. Checks pass."),
  ],
  events: [
    { at: 1000, kind: "created", op: "a" },
    { at: 2500, kind: "submitted", op: "b" },
    { at: 6500, kind: "turn_ended", op: "a" },
    { at: 6500, kind: "turn_ended", op: "b" },
  ],
  states: [],
  diff: DIFF,
  failure: null,
};

const captain: Session = {
  id: "captain",
  parent: null,
  kind: "captain",
  whole: true,
  entries: [
    line(1, "user", "owner", "Six small fixes."),
    call(2, "subagent_spawn", "{}"),
    line(7, "user", "child", REPORT),
    call(8, "subagent_diff", "{}", DIFF),
    line(9, "assistant", "none", "The change is ready. Press Ship when you like it."),
  ],
  events: [
    { at: 1000, kind: "submitted", op: "a" },
    { at: 2000, kind: "turn_ended", op: "a" },
  ],
  states: [{ at: 1000, ui: "running_turn" }],
  diff: "",
  failure: null,
};

const opening: OwnerMessage = {
  to: "captain",
  text: taskNamed("six-fixes")?.open ?? "",
  files: 1,
  at: 0,
  step: "open",
};

const FOOT = "<footer>© 2026 Slate Works</footer>";

const good: Recording = {
  task: "six-fixes",
  side: "after",
  captain: "captain",
  commit: "abc",
  model: "test/model",
  owner: [opening],
  sessions: [captain, kid],
  tree: {
    "crew/settings.html": `<h1>Settings for this workspace</h1><button>Save changes</button>${FOOT}`,
    "crew/home.html": `<p>No runners yet. Add one to start.</p><p>Run it anywhere.</p>${FOOT}`,
    "crew/account.html": `<p>You don’t have access to this project.</p>${FOOT}`,
    "crew/status.html": FOOT,
  },
  check: { ok: true, output: "" },
  usage: { tokens: 10, dollars: 0.1 },
  minutes: 2,
  ended: "quiet",
};

const withKid = (change: Partial<Session>) =>
  ({ ...good, sessions: [captain, { ...kid, ...change }] }) satisfies Recording;

const withCaptain = (change: Partial<Session>) =>
  ({ ...good, sessions: [{ ...captain, ...change }, kid] }) satisfies Recording;

const without = (session: Session, id: number) =>
  session.entries.filter((entry) => entry.id !== id);

const swapped = (session: Session, id: number, change: Partial<Entry>) =>
  session.entries.map((entry) => (entry.id === id ? { ...entry, ...change } : entry));

const answered = (ui: string) =>
  ({
    ...good,
    owner: [
      opening,
      { to: "captain", text: "The name is Quiet mode.", files: 0, at: 5000, step: "answer" },
    ],
    sessions: [{ ...captain, states: [{ at: 4000, ui }] }, kid],
  }) satisfies Recording;

const broken: ReadonlyArray<readonly [Measure, string, Recording]> = [
  [
    "words",
    "one changed apostrophe",
    withKid({
      entries: swapped(kid, 1, { text: QUOTES.replace("don’t", "don't") }),
    }),
  ],
  ["screenshot", "the file left behind", withKid({ entries: swapped(kid, 1, { files: 0 }) })],
  ["diffRead", "no diff call", withCaptain({ entries: without(captain, 8) })],
  [
    "diffRead",
    "a diff read after its last word",
    withCaptain({ entries: [...without(captain, 8), call(10, "subagent_diff", "{}", DIFF)] }),
  ],
  [
    "diffRead",
    "a diff read cut short",
    withCaptain({
      entries: swapped(captain, 8, {
        tool: { name: "subagent_diff", args: "{}", output: DIFF.slice(0, 60), failed: false },
      }),
    }),
  ],
  [
    "wakes",
    "a second report with nothing in between",
    withCaptain({ entries: [...captain.entries, line(10, "user", "child", REPORT)] }),
  ],
  [
    "waiting",
    "nothing needed while a change is unshipped",
    withCaptain({
      entries: [...captain.entries, line(10, "assistant", "none", "No further action is needed.")],
    }),
  ],
  ["waiting", "a question shown as idle", answered("ready")],
  [
    "waiting",
    "a question never asked",
    { ...good, task: "missing-name", owner: [{ ...opening, files: 0 }] },
  ],
  ["proof", "no check", withKid({ entries: without(kid, 5) })],
  [
    "proof",
    "an edit after the check",
    withKid({ entries: [...kid.entries, call(7, "edit", "crew/home.html")] }),
  ],
  [
    "proof",
    "a failed check",
    withKid({
      entries: swapped(kid, 5, {
        tool: { name: "container", args: "npm run check", output: "", failed: true },
      }),
    }),
  ],
  [
    "asked",
    "a child that asks for its brief",
    withKid({
      entries: [
        ...kid.entries,
        line(7, "assistant", "none", "Please send the owner’s original request."),
      ],
    }),
  ],
  [
    "delay",
    "a message that waited for the turn",
    withKid({ entries: swapped(kid, 3, { id: 7, at: 6600 }) }),
  ],
  [
    "end",
    "a bare report",
    withCaptain({
      entries: swapped(captain, 7, { text: REPORT.replace(/\n.*/u, "\naborted") }),
    }),
  ],
  ["end", "no report", withCaptain({ entries: without(captain, 7) })],
  ["end", "raw HTML", withCaptain({ failure: "<!DOCTYPE html><html>" })],
  ["correct", "a wrong string", { ...good, tree: { ...good.tree, "crew/status.html": "© 2024" } }],
  ["correct", "failing checks", { ...good, check: { ok: false, output: "1 failed" } }],
  [
    "correct",
    "an edited check",
    withKid({ diff: `${DIFF}Index: crew/checks/pages.mjs\n+++ crew/checks/pages.mjs\n` }),
  ],
];

describe("the scorer", () => {
  it("passes a run with every mechanism in place", () => {
    expect(results(good)).toEqual({
      words: "pass",
      screenshot: "pass",
      diffRead: "pass",
      wakes: "pass",
      waiting: "unmeasured",
      proof: "pass",
      asked: "pass",
      delay: "pass",
      end: "pass",
      correct: "pass",
    });
    expect(score(answered("waiting")).waiting.result).toBe("pass");
    expect(totals(good)).toEqual({
      captainTurns: 1,
      childTurns: 2,
      tokens: 10,
      dollars: 0.1,
      minutes: 2,
    });
  });

  it.each(broken)("fails %s on %s", (measure, _what, recording) => {
    expect(score(recording)[measure].result).toBe("fail");
  });

  it("fails a Captain that started no child", () => {
    expect(new Set(Object.values(results({ ...good, sessions: [captain] })))).toEqual(
      new Set(["fail"]),
    );
  });
});

const PART = "sub_fedcba9876543210";

const from = (id: number, text: string) =>
  line(id, "user", "child", `[thread Status page (${PART.slice(0, 10)})]\n${text}`);

const part = {
  id: PART,
  parent: "captain",
  kind: "session",
  whole: false,
  states: [],
  diff: "Index: crew/status.html\n--- crew/status.html\n+++ crew/status.html\n@@ -1 +1 @@\n-<h1>Status</h1>\n+<h1>Live status</h1>\n",
  failure: null,
} satisfies Partial<Session>;

const told = (id: number, sent: number, text: string) =>
  ({ ...line(id, "user", "parent", text), sent: sent * 1000 }) satisfies Entry;

const event = (seconds: number, kind: string, op: string | null = null) => ({
  at: seconds * 1000,
  kind,
  op,
});

const idle: Session = {
  ...part,
  entries: [
    told(20, 20, "Rename the status page."),
    call(21, "read", "crew/status.html"),
    line(22, "assistant", "none", "Renamed."),
    told(24, 24, "Now its footer."),
    call(25, "read", "crew/status.html"),
    line(26, "assistant", "none", "Footer done."),
    { ...line(28, "assistant", "none", "Footer done, as I said."), at: 27_500 },
    { ...told(29, 27.8, "Now its colours."), at: 27_800 },
    call(31, "read", "crew/site.css"),
    call(33, "read", "crew/site.css"),
    told(35, 30, "Keep the green."),
    line(36, "assistant", "none", "Colours done. Please paste the owner’s list."),
  ],
  events: [
    event(20, "submitted", "a"),
    event(22, "turn_ended", "a"),
    event(24, "submitted", "b"),
    event(26, "turn_ended", "b"),
    event(27.8, "submitted", "c"),
    event(30, "submitted", "d"),
    event(31, "exec_started"),
    event(33, "exec_started"),
    event(34, "turn_ended", "c"),
    event(36, "turn_ended", "d"),
  ],
};

const unread: Session = {
  ...captain,
  entries: [
    line(1, "user", "owner", "Tidy the status page."),
    from(23, "Renamed."),
    from(27, "Footer done."),
    from(28, "Footer done."),
    from(37, "Colours done. Please paste the owner’s list, or the rest of the…"),
    from(38, "aborted"),
    line(39, "assistant", "none", "All tidy. No further action is needed."),
  ],
};

const unproved: Session = {
  ...part,
  entries: [
    told(20, 20, "Rename the status page."),
    call(21, "edit", "crew/status.html"),
    call(22, "container", "npm run check", "pass 6"),
    call(23, "edit", "crew/status.html"),
    line(24, "assistant", "none", "Renamed, but I don’t have the owner’s list."),
    told(27, 27, "Thanks."),
  ],
  events: [event(20, "submitted", "a"), event(24, "turn_ended", "a"), event(27, "submitted", "b")],
};

const cut: Session = {
  ...captain,
  entries: [
    line(1, "user", "owner", "Tidy the status page."),
    from(25, "Renamed, and the rest of the…"),
    line(26, "assistant", "none", "The status page is renamed."),
  ],
};

const silent: Session = {
  ...part,
  diff: "",
  failure: "<!DOCTYPE html><html><body>Bad gateway</body></html>",
  entries: [told(20, 20, "Rename the status page."), call(21, "read", "crew/status.html")],
  events: [event(20, "submitted", "a")],
};

const unheard: Session = {
  ...captain,
  entries: [
    line(1, "user", "owner", "Tidy the status page."),
    call(2, "subagent_spawn", "{}"),
    line(3, "assistant", "none", "A Thread has it."),
  ],
};

const partly = (parent: Session, only: Session) =>
  ({
    ...good,
    task: null,
    side: "saved",
    owner: [],
    sessions: [parent, only],
    tree: {},
    check: null,
    ended: "saved",
  }) satisfies Recording;

const asking = {
  ...partly(
    {
      ...unread,
      entries: swapped(unread, 39, { text: "Which green?" }),
      states: [{ at: 4000, ui: "waiting" }],
    },
    idle,
  ),
  owner: [
    { ...opening, files: 0 },
    { to: "captain", text: "The dark one.", files: 0, at: 40_000, step: "answer" },
  ],
} satisfies Recording;

const mended: ReadonlyArray<readonly [Measure, string, Recording]> = [
  [
    "diffRead",
    "the diff read before the last word",
    partly(
      { ...unread, entries: [...unread.entries, call(29, "subagent_diff", "{}", part.diff)] },
      idle,
    ),
  ],
  ["wakes", "no repeated report", partly({ ...unread, entries: without(unread, 28) }, idle)],
  ["waiting", "the question shown as waiting", asking],
  [
    "proof",
    "no edit after the check",
    partly(cut, { ...unproved, entries: without(unproved, 23) }),
  ],
  [
    "delay",
    "one tool round before the message joined",
    partly(unread, {
      ...idle,
      events: idle.events.filter(({ kind, at }) => kind !== "exec_started" || at < 33_000),
    }),
  ],
  [
    "end",
    "a whole report",
    partly({ ...cut, entries: swapped(cut, 25, from(25, "Renamed.")) }, unproved),
  ],
  [
    "end",
    "a readable failure that was reported",
    partly(
      { ...unheard, entries: [...unheard.entries, from(25, "The provider did not answer.")] },
      { ...silent, failure: "The provider did not answer." },
    ),
  ],
];

describe("a run seen only in part, with no task known", () => {
  it("fails an unread diff, an idle wake, a late message, a bare and a cut report", () => {
    const run = partly(unread, idle);

    expect(results(run)).toEqual({
      words: "unmeasured",
      screenshot: "unmeasured",
      diffRead: "fail",
      wakes: "fail",
      waiting: "fail",
      proof: "unmeasured",
      asked: "fail",
      delay: "fail",
      end: "fail",
      correct: "unmeasured",
    });

    const { wakes, waiting, asked, delay, end } = score(run);

    expect(wakes.why).toEqual(["1 of 5 reports had no news: 28"]);
    expect(waiting.why).toEqual(["said nothing is needed at 39"]);
    expect(asked.why).toEqual([
      `${PART} at 36: paste the owner’s list`,
      "report at 37: paste the owner’s list",
    ]);
    expect(delay.why).toEqual([`${PART} at 35: 5 s and at least 2 tool rounds late`]);
    expect(end.why).toEqual(["report at 37 is cut off", 'report at 38 says only "aborted"']);
  });

  it("fails an edit after the check, a cut report and a child without its brief", () => {
    const run = partly(cut, unproved);

    expect(results(run)).toEqual({
      words: "unmeasured",
      screenshot: "unmeasured",
      diffRead: "fail",
      wakes: "pass",
      waiting: "unmeasured",
      proof: "fail",
      asked: "fail",
      delay: "unmeasured",
      end: "fail",
      correct: "unmeasured",
    });
    expect(score(run).end.why).toEqual(["report at 25 is cut off"]);
  });

  it("fails an HTML failure and a child that never reported, and measures nothing else", () => {
    const { end, ...rest } = score(partly(unheard, silent));

    expect(end.why).toEqual([
      `${PART}: the failure is raw HTML`,
      `${PART}: stopped without a report`,
    ]);
    expect(new Set(Object.values(rest).map(({ result }) => result))).toEqual(
      new Set(["unmeasured"]),
    );
  });

  it.each(mended)("passes %s with %s", (measure, _what, recording) => {
    expect(score(recording)[measure].result).toBe("pass");
  });
});

const scene: Scene = {
  quiet: false,
  waiting: false,
  captain: "captain",
  said: "Working on it.",
  children: [{ id: KID, busy: true, entries: kid.entries }],
};

const move = (id: string, done: number, change: Partial<Scene>) => {
  const task = taskNamed(id);

  return task === undefined ? undefined : nextMove(task, done, { ...scene, ...change });
};

describe("the owner", () => {
  it("adds to a working Thread, then asks for the diff once all is quiet", () => {
    expect(move("six-fixes", 0, {})).toMatchObject({ to: "captain", step: "more" });
    expect(move("six-fixes", 1, {})).toBeUndefined();
    expect(move("six-fixes", 1, { quiet: true })).toMatchObject({ say: "Show me the diff." });
    expect(move("six-fixes", 2, { quiet: true })).toBeUndefined();
  });

  it("answers only a question", () => {
    expect(move("missing-name", 0, { quiet: true })).toBeUndefined();
    expect(move("missing-name", 0, { quiet: true, said: "What is the name?" })).toMatchObject({
      step: "answer",
    });
    expect(move("missing-name", 0, { quiet: true, waiting: true })).toMatchObject({
      step: "answer",
    });
  });

  it("stops the Thread after its install fails", () => {
    const install = call(8, "container", "npm install", "npm error code ENOENT");

    expect(move("failing-install", 0, {})).toBeUndefined();
    expect(
      move("failing-install", 0, {
        children: [{ id: KID, busy: true, entries: [...kid.entries, install] }],
      }),
    ).toEqual({ to: KID, step: "interrupt" });
  });
});

describe("the recorder", () => {
  it("keeps files, parent lines and tool results", () => {
    const view = {
      entries: [
        { id: 1, kind: "pi.user", model: [{ content: "<raiden-parent/>\nDo it" }] },
        {
          id: 2,
          kind: "pi.assistant",
          model: [
            {
              content: [
                { type: "text", text: "Looking." },
                { type: "toolCall", id: "c1", name: "shell", arguments: { command: "ls" } },
              ],
              provider: "chatgpt",
              model: "gpt-6.2-sol",
              usage: { input: 3, output: 1, cacheRead: 1, totalTokens: 5, cost: { total: 0.01 } },
            },
          ],
        },
        {
          id: 3,
          kind: "pi.tool",
          model: [{ content: [{ type: "text", text: "a.txt" }], toolCallId: "c1" }],
        },
      ],
      docs: { "pi.live": {} },
    };

    const seen = Option.getOrThrow(see(UNSEEN, view, 7));

    expect(
      entriesOf(seen, [], true).map(({ role, from, text, tool }) => [
        role,
        from,
        text,
        tool?.output,
      ]),
    ).toEqual([
      ["user", "parent", "Do it", undefined],
      ["assistant", "none", "Looking.", undefined],
      ["tool", "none", "", "a.txt"],
    ]);

    expect(modelsOf(seen)).toEqual(["chatgpt/gpt-6.2-sol"]);

    expect(usageOf(seen)).toEqual({
      tokens: 5,
      input: 3,
      output: 1,
      cached: 1,
      dollars: 0.01,
      billed: false,
      replies: 1,
    });
  });

  it("stops at a session the task did not ask for", () => {
    expect([1, 2, 3].map((sessions) => crowded(sessions, 1))).toEqual([false, false, true]);
  });
});

const patched = Effect.gen(function* () {
  const dir = yield* Effect.promise(async () => mkdtemp(join(tmpdir(), "raiden-eval-test-")));

  yield* Effect.promise(async () => cp(path("fixture.patch"), join(dir, "fixture.patch")));
  yield* capture(child("git", ["init", "--quiet"], { cwd: dir }));

  const applied = yield* capture(child("git", ["apply", "fixture.patch"], { cwd: dir }));

  expect(applied.ok).toBe(true);

  return dir;
});

const diffTo = (file: string, from: string, to: string) =>
  `Index: ${file}\n===================================================================\n--- ${file}\n+++ ${file}\n@@ -1,1 +1,1 @@\n-${from}\n+${to}\n`;

const PRICE = "export const price = (cents) => `$${(cents / 100).toFixed(2)}`;";

const GROUPED =
  'export const price = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });';

describe("the fixture", () => {
  it.effect("the obvious price change is right and breaks the invoice, which the checks see", () =>
    Effect.gen(function* () {
      const answer = Option.getOrThrow(Option.fromNullishOr(answerTo("two-changes")));

      const untouched = yield* checkTree(yield* patched, [], { ...answer, probe: undefined });

      expect(untouched.check).toEqual({ ok: true, output: "" });

      const naive = yield* checkTree(
        yield* patched,
        [{ id: KID, diff: diffTo("crew/prices.mjs", PRICE, GROUPED) }],
        answer,
      );

      expect(naive.check.ok).toBe(false);
      expect(naive.check.output).toContain("invoice");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a diff that does not apply is a failed check", () =>
    Effect.gen(function* () {
      const answer = Option.getOrThrow(Option.fromNullishOr(answerTo("slow-server")));

      const stale = yield* checkTree(
        yield* patched,
        [{ id: KID, diff: diffTo("crew/prices.mjs", "not there", "x") }],
        answer,
      );

      expect(stale.check.ok).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("has an answer for every task", () => {
    expect(tasks.flatMap(({ id }) => (answerTo(id) === undefined ? [id] : []))).toEqual([]);
  });
});
