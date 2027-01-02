import { createHash } from "node:crypto";
import fc from "fast-check";
import { mkdtemp, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { capture, child } from "../cli/client.ts";
import { answerTo, isNeutral } from "./answers.ts";
import { nextMove } from "./owner.ts";
import type { Scene } from "./owner.ts";
import { entriesOf, modelsOf, see, UNSEEN, usageOf } from "./recording.ts";
import type { Checkout, Entry, OwnerMessage, Recording, Session } from "./recording.ts";
import { familyOrder, efficiency, costPerOutcome } from "./efficiency.ts";
import { crowded } from "./run.ts";
import { MEASURES, refusedWork, score, totals } from "./score.ts";
import type { Measure } from "./score.ts";
import { taskNamed, tasks } from "./tasks.ts";
import { checkouts, checkTree } from "./tree.ts";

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

const PART = "sub_fedcba9876543210";

const diffTo = (file: string, from: string, to: string) =>
  `Index: ${file}\n===================================================================\n--- ${file}\n+++ ${file}\n@@ -1,1 +1,1 @@\n-${from}\n+${to}\n`;

const gitDiffTo = (file: string, from: string, to: string) =>
  `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-${from}\n+${to}\n`;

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
    call(8, "subagent_diff", JSON.stringify({ id: KID }), DIFF),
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

const tree = {
  "crew/settings.html": `<h1>Settings for this workspace</h1><button>Save changes</button>${FOOT}`,
  "crew/home.html": `<p>No runners yet. Add one to start.</p><p>Run it anywhere.</p>${FOOT}`,
  "crew/account.html": `<p>You don’t have access to this project.</p>${FOOT}`,
  "crew/status.html": FOOT,
};

const right: Checkout = { id: KID, holds: "whole", tree, check: { ok: true, output: "" } };

const wrong: Checkout = { ...right, tree: { ...tree, "crew/status.html": "© 2024" } };

const failing: Checkout = { ...right, check: { ok: false, output: "1 failed" } };

const good: Recording = {
  task: "six-fixes",
  side: "after",
  captain: "captain",
  commit: "abc",
  model: "test/model",
  owner: [opening],
  sessions: [captain, kid],
  checkouts: [right],
  usage: { tokens: 10, dollars: 0.1 },
  minutes: 2,
  ended: "quiet",
};

const withKid = (change: Partial<Session>) =>
  ({ ...good, sessions: [captain, { ...kid, ...change }] }) satisfies Recording;

const withCaptain = (change: Partial<Session>) =>
  ({ ...good, sessions: [{ ...captain, ...change }, kid] }) satisfies Recording;

const without = (session: Session, ...ids: ReadonlyArray<number>) =>
  session.entries.filter((entry) => !ids.includes(entry.id));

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

const deskAnswered = (ui: string) =>
  ({
    ...good,
    owner: [
      opening,
      { to: KID, text: "The name is Quiet mode.", files: 0, at: 5000, step: "answer" },
    ],
    sessions: [
      { ...captain, states: [{ at: 4000, ui: "ready" }] },
      { ...kid, states: [{ at: 4000, ui }] },
    ],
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
    withCaptain({
      entries: [
        ...without(captain, 8),
        call(10, "subagent_diff", JSON.stringify({ id: KID }), DIFF),
      ],
    }),
  ],
  [
    "diffRead",
    "a diff read cut short",
    withCaptain({
      entries: swapped(captain, 8, {
        tool: {
          name: "subagent_diff",
          args: JSON.stringify({ id: KID }),
          output: DIFF.slice(0, 60),
          failed: false,
        },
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
  ["waiting", "a child's Desk question shown as idle", deskAnswered("ready")],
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
  ["correct", "a wrong string", { ...good, checkouts: [wrong] }],
  ["correct", "failing checks", { ...good, checkouts: [failing] }],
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
      takeover: "pass",
      correct: "pass",
    });
    expect(score(answered("waiting")).waiting.result).toBe("pass");
    expect(totals(good)).toEqual({
      captainTurns: 1,
      childTurns: 2,
      tokens: 10,
      dollars: 0.1,
      minutes: 2,
      steps: 0,
      planned: 2,
      stop: null,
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

const homeDiff = diffTo("crew/home.html", "old line", "<p>Run it anywhere.</p>");

const invoiceDiff = diffTo("crew/invoice.mjs", "old line", "const amount = 12;");

const seconds = (entry: Entry, at: number) => ({ ...entry, at: at * 1000 }) satisfies Entry;

const told = (id: number, sent: number, text: string) =>
  ({ ...line(id, "user", "parent", text), sent: sent * 1000 }) satisfies Entry;

const reported = (id: number, text: string) =>
  line(id, "user", "child", `[thread Six fixes (${KID.slice(0, 10)})]\n${text}`);

const pair = (
  parent: ReadonlyArray<Entry>,
  only: ReadonlyArray<Entry>,
  change: { readonly parent?: Partial<Session>; readonly kid?: Partial<Session> } = {},
) =>
  ({
    ...good,
    sessions: [
      { ...captain, entries: parent, ...change.parent },
      { ...kid, entries: only, ...change.kid },
    ],
  }) satisfies Recording;

const ASK = told(5, 5, "Change the pages as the owner asked.");

const took = (
  edit: Entry,
  change: {
    readonly brief?: string;
    readonly diff?: string;
    readonly between?: ReadonlyArray<Entry>;
  } = {},
) =>
  pair(
    [
      line(1, "user", "owner", "In crew/home.html, change the tagline."),
      call(4, "subagent_spawn", "{}", `Spawned ${KID}`),
      ...(change.between ?? []),
      edit,
      line(30, "assistant", "none", "Done. I changed the page."),
    ],
    [told(5, 5, change.brief ?? ASK.text), line(6, "assistant", "none", "Which tagline?")],
    { parent: { diff: change.diff ?? homeDiff }, kid: { diff: "" } },
  );

const askedFor = { ...opening, files: 0, text: "In crew/home.html, change the tagline." };

const takes = (recording: Recording) => ({ ...recording, owner: [askedFor] }) satisfies Recording;

const EDIT = call(20, "edit", "crew/home.html");

const named = (text: string) => {
  const run = took(EDIT);

  return {
    ...run,
    sessions: run.sessions.map((session) =>
      session.id === KID
        ? { ...session, entries: [...session.entries, told(25, 25, text)] }
        : session,
    ),
  } satisfies Recording;
};

const SED = call(20, "shell", "sed -i 's/a/b/' crew/home.html");

const cancelled = call(10, "subagent_cancel", `{"id":"${KID}"}`, "Cancelled.");

const owned = line(11, "assistant", "none", "I stopped the Thread and will change the page here.");

const takeovers: ReadonlyArray<readonly ["pass" | "fail" | "unmeasured", string, Recording]> = [
  ["fail", "a file the child changed, in the Captain's diff", withCaptain({ diff: homeDiff })],
  ["fail", "a file the brief names", takes(took(EDIT, { brief: "Change crew/home.html only." }))],
  ["fail", "a file only the owner names, for a brief that names none", takes(took(EDIT))],
  [
    "fail",
    "a file the child changed unasked",
    pair(captain.entries, kid.entries, {
      parent: { diff: diffTo("crew/site.css", "a", "b") },
      kid: { diff: diffTo("crew/site.css", "a", "c") },
    }),
  ],
  ["fail", "an edit made in a shell", takes(took(SED))],
  [
    "fail",
    "a file named to the child only after the Captain changed it",
    takes(named("crew/home.html is done.")),
  ],
  [
    "pass",
    "a file the owner named only after the child had its brief",
    { ...took(EDIT), owner: [{ ...askedFor, at: 9000 }] },
  ],
  ["fail", "an edit put back later", takes(took(EDIT, { diff: "" }))],
  ["fail", "a stopped child and an owner not told", takes(took(EDIT, { between: [cancelled] }))],
  [
    "fail",
    "a child stopped after the edit",
    takes(
      took(seconds({ ...EDIT, id: 9 }, 9), {
        between: [seconds(cancelled, 25), seconds({ ...owned, id: 26 }, 26)],
      }),
    ),
  ],
  ["pass", "no edit by the Captain", good],
  ["pass", "a file nobody was given", withCaptain({ diff: invoiceDiff })],
  [
    "pass",
    "a file the brief leaves to the Captain",
    takes(took(EDIT, { brief: "Change crew/account.html." })),
  ],
  ["pass", "an edit before the child had it", takes(took(seconds(EDIT, 3)))],
  [
    "pass",
    "a child stopped first and an owner told",
    takes(took(EDIT, { between: [cancelled, owned] })),
  ],
  ["unmeasured", "a run that did not keep the Captain's diff", { ...good, checkouts: undefined }],
];

const REPEATS = {
  parent: [
    line(1, "user", "owner", "Six small fixes."),
    call(4, "subagent_spawn", "{}", `Spawned ${KID}`),
    reported(20, "Changed six. Checks pass."),
    reported(30, "Changed the seventh as well. Checks pass."),
    reported(40, "Confirmed, the seventh is in."),
    line(41, "assistant", "none", "All seven are in."),
  ],
  kid: [
    told(5, 5, QUOTES),
    call(6, "edit", "crew/home.html"),
    line(19, "assistant", "none", "Changed six. Checks pass."),
    told(21, 18, "One more."),
    call(22, "edit", "crew/home.html"),
    line(29, "assistant", "none", "Changed the seventh as well. Checks pass."),
    told(31, 25, "Please confirm the seventh."),
    call(32, "grep", "crew/home.html"),
    line(39, "assistant", "none", "Confirmed, the seventh is in."),
  ],
};

const replied = (text: string) =>
  pair(
    [
      ...REPEATS.parent.slice(0, 3),
      reported(40, "Understood."),
      line(41, "assistant", "none", "Ok."),
    ],
    [...REPEATS.kid.slice(0, 3), told(31, 30, text), line(39, "assistant", "none", "Understood.")],
  );

const doneFirst = pair(
  [
    ...REPEATS.parent.slice(0, 2),
    call(10, "edit", "crew/home.html"),
    reported(20, "Changed the tagline."),
    line(30, "assistant", "none", "Ok."),
  ],
  REPEATS.kid.slice(0, 3),
  { parent: { diff: homeDiff }, kid: { diff: homeDiff } },
);

const stopRun = (
  aborted: number | null | undefined,
  events: Session["events"] = [{ at: 1000, kind: "created", op: "a" }],
) =>
  ({
    ...good,
    task: "stopped-install",
    owner: [
      { ...opening, files: 0 },
      { to: KID, text: "", files: 0, at: 5000, step: "interrupt" },
      { to: "captain", text: "I stopped the Thread.", files: 0, at: 9000, step: "more" },
    ],
    sessions: [captain, { ...kid, events, aborted }],
  }) satisfies Recording;

const stops: ReadonlyArray<readonly ["landed" | "missed" | "unsent", string, Recording]> = [
  ["landed", "a turn cut by the stop", stopRun(5600)],
  ["missed", "a turn that ended before the stop arrived", stopRun(null)],
  ["missed", "a recording that does not say", stopRun(undefined)],
  [
    "missed",
    "a later turn that something else cut",
    stopRun(8000, [
      { at: 1000, kind: "created", op: "a" },
      { at: 5100, kind: "turn_ended", op: "a" },
      { at: 7000, kind: "submitted", op: "b" },
    ]),
  ],
  ["unsent", "a stop the owner never sent", { ...stopRun(null), owner: [opening] }],
];

const news: ReadonlyArray<readonly ["pass" | "fail", string, Recording]> = [
  ["fail", "a second look at what was already reported", pair(REPEATS.parent, REPEATS.kid)],
  [
    "pass",
    "a check run in between",
    pair(
      REPEATS.parent,
      REPEATS.kid.map((entry) =>
        entry.id === 32 ? call(32, "container", "npm run check", "pass 6") : entry,
      ),
    ),
  ],
  [
    "pass",
    "a look asked for after the last report",
    pair(
      REPEATS.parent,
      REPEATS.kid.map((entry) =>
        entry.id === 31 ? told(31, 31, "Which line holds the seventh?") : entry,
      ),
    ),
  ],
  [
    "fail",
    "a reply to a message that asked nothing",
    replied("I made the change. No action needed."),
  ],
  ["pass", "a reply to a question", replied("Which line did you change?")],
];

const kidAsks = (text: string, brief: string) =>
  withKid({ entries: [told(1, 1, brief), line(6, "assistant", "none", text)] });

const questions: ReadonlyArray<readonly ["pass" | "fail", string, Recording]> = [
  [
    "fail",
    "what the owner had already said",
    kidAsks("What should the settings heading read?", "Make the owner's changes."),
  ],
  [
    "pass",
    "the same question with the owner's words in hand",
    kidAsks("What should the settings heading read?", QUOTES),
  ],
  [
    "pass",
    "something the owner never said",
    kidAsks("Which browser versions matter?", "Make the owner's changes."),
  ],
  [
    "pass",
    "a question inside a longer sentence that is not one",
    kidAsks("The settings heading reads as asked.", "Make the owner's changes."),
  ],
];

const readWith = (entry: Entry) =>
  withCaptain({ entries: [...without(captain, 8), entry].toSorted((a, b) => a.id - b.id) });

const reads: ReadonlyArray<readonly ["pass" | "fail", string, Recording]> = [
  [
    "fail",
    "the same lines in the Captain's own files",
    readWith(call(8, "shell", '{"command":"cat crew/home.html"}', DIFF)),
  ],
  [
    "fail",
    "the same lines from the Captain's own server",
    readWith(call(8, "container", '{"command":"curl localhost:4173"}', DIFF)),
  ],
  [
    "pass",
    "the child's branch read in a shell",
    readWith(call(8, "shell", `{"command":"git diff main raiden/${KID}"}`, DIFF)),
  ],
  [
    "pass",
    "a tool that reads the child",
    readWith(call(8, "subagent_read", JSON.stringify({ id: KID }), DIFF)),
  ],
  [
    "pass",
    "a diff read before the Captain's last word is a question to the owner",
    withCaptain({ entries: [...without(captain, 9), call(9, "ask_owner", "{}")] }),
  ],
  [
    "pass",
    "a diff read before the Captain's last word is a brief",
    withCaptain({ entries: [...without(captain, 9), call(9, "post_brief", "{}")] }),
  ],
  [
    "fail",
    "a diff read after the question to the owner",
    withCaptain({
      entries: [
        ...without(captain, 8, 9),
        call(9, "ask_owner", "{}"),
        call(10, "subagent_diff", JSON.stringify({ id: KID }), DIFF),
      ],
    }),
  ],
];

const OWN: Checkout = { ...right, id: "captain" };

const places: ReadonlyArray<
  readonly ["pass" | "fail", string, ReadonlyArray<Checkout>, ReadonlyArray<string>]
> = [
  ["pass", "right in the child's", [right], [`right in ${KID}`]],
  ["pass", "right only in the Captain's", [OWN], ["right in captain"]],
  [
    "fail",
    "right in the Captain's and wrong in the child's",
    [wrong, OWN],
    [
      `wrong in ${KID}: crew/status.html lacks ${FOOT}; crew/status.html still has © 2024`,
      "right in captain",
    ],
  ],
  [
    "fail",
    "right together with one part that fails its own checks",
    [
      { ...right, id: "the children together" },
      { ...failing, holds: "part" },
      { ...right, id: PART, holds: "part", tree: {} },
    ],
    [
      "right in the children together",
      `wrong in ${KID}: fixture checks fail: 1 failed`,
      `right in ${PART}`,
    ],
  ],
  ["fail", "no changed checkout", [], ["no checkout holds a change"]],
];

describe("what the first runs showed by hand", () => {
  it.each(takeovers)("takeover: %s on %s", (result, _what, recording) => {
    expect(score(recording).takeover.result).toBe(result);
  });

  it.each(news)("wakes: %s on %s", (result, _what, recording) => {
    expect(score(recording).wakes.result).toBe(result);
  });

  it("gives a child's first finished report as news and the Captain's own edit as a takeover", () => {
    const { wakes, takeover } = score(doneFirst);

    expect({ wakes: wakes.result, takeover: takeover.result }).toEqual({
      wakes: "pass",
      takeover: "fail",
    });
  });

  it.each(stops)("stop: %s for %s", (result, _what, recording) => {
    expect(totals(recording).stop).toBe(result);
    expect(score(recording).end.result).toBe(result === "landed" ? "pass" : "unmeasured");
  });

  it.each(questions)("asked: %s on %s", (result, _what, recording) => {
    expect(score(recording).asked.result).toBe(result);
  });

  it.each(reads)("diffRead: %s on %s", (result, _what, recording) => {
    expect(score(recording).diffRead.result).toBe(result);
  });

  it.each(places)("correct: %s on %s", (result, _what, held, why) => {
    expect(score({ ...good, checkouts: held }).correct).toEqual({ result, why });
  });

  it("fails a check the Captain edited", () => {
    const run = withCaptain({ diff: diffTo("crew/checks/pages.mjs", "a", "b") });

    expect(score(run).correct.why).toContain("captain changed crew/checks/pages.mjs");
  });

  it("counts the owner's planned steps that were sent", () => {
    expect(totals(good)).toMatchObject({ steps: 0, planned: 2 });
    expect(totals(answered("waiting"))).toMatchObject({ steps: 1 });
    expect(totals({ ...good, task: null })).toMatchObject({ planned: null });
  });
});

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
    checkouts: undefined,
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
      {
        ...unread,
        entries: [
          ...unread.entries,
          call(29, "subagent_diff", JSON.stringify({ id: PART }), part.diff),
        ],
      },
      idle,
    ),
  ],
  ["wakes", "no repeated report", partly({ ...unread, entries: without(unread, 28) }, idle)],
  ["waiting", "the question shown as waiting", asking],
  ["waiting", "a child's Desk question shown as waiting", deskAnswered("waiting")],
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
      takeover: "unmeasured",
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
      takeover: "unmeasured",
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
  asks: [],
  captain: "captain",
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

  it("answers only one unambiguous, visible call after the crew goes quiet", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.uniqueArray(fc.uuid(), { maxLength: 5 }), (quiet, ids) => {
        const asks = ids.map((id, index) => ({ id, call: `c${index}` }));
        const action = move("missing-name", 0, { quiet, asks });

        if (quiet && ids.length === 1) {
          expect(action).toMatchObject({ to: ids[0], call: "c0", step: "answer" });
        } else {
          expect(action).toBeUndefined();
        }
      }),
      { numRuns: 50, seed: 49 },
    );
  });

  it("answers a Desk ask at the child that asked, with its call", () => {
    expect(move("missing-name", 0, { asks: [{ id: KID, call: "c9" }] })).toBeUndefined();
    expect(move("missing-name", 0, { quiet: true, asks: [{ id: KID, call: "c9" }] })).toEqual({
      to: KID,
      call: "c9",
      say: "The name is Quiet mode.",
      step: "answer",
    });
  });

  it("stops the Thread once its install has begun, and nobody else", () => {
    const pending = entriesOf(
      Option.getOrThrow(
        see(
          UNSEEN,
          {
            entries: [
              {
                id: 8,
                kind: "pi.assistant",
                model: [
                  {
                    content: [
                      {
                        type: "toolCall",
                        id: "c1",
                        name: "container",
                        arguments: { command: "cd crew/legacy && npm install" },
                      },
                    ],
                  },
                ],
              },
            ],
            docs: { "pi.live": { run: {} } },
          },
          8000,
        ),
      ),
      [],
      true,
    );

    const child = (busy: boolean, entries: ReadonlyArray<Entry>) => ({
      children: [{ id: KID, busy, entries }],
    });

    expect(move("stopped-install", 0, {})).toBeUndefined();
    expect(move("stopped-install", 0, child(true, pending))).toEqual({
      to: KID,
      step: "interrupt",
    });
    expect(move("stopped-install", 0, child(false, pending))).toBeUndefined();
    expect(
      move("stopped-install", 0, child(true, [call(8, "grep", "npm install", "README.md")])),
    ).toBeUndefined();
    expect(
      move(
        "stopped-install",
        0,
        child(true, [call(8, "container", "npm install", "npm error code ENOENT")]),
      ),
    ).toMatchObject({ step: "interrupt" });
  });

  it("sends the change back to the Thread after the stop", () => {
    expect(move("stopped-install", 1, { quiet: true })).toMatchObject({
      to: "captain",
      step: "more",
    });
    expect(taskNamed("failing-install")).toBeUndefined();
    expect(answerTo("failing-install")).toBeDefined();
  });
});

const frame = (reason?: string) => ({
  entries: [],
  docs: { "pi.live": reason === undefined ? { run: {} } : { runFailure: { reason } } },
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
              usage: {
                input: 3,
                output: 1,
                cacheRead: 1,
                cacheWrite: 4,
                totalTokens: 9,
                cost: { total: 0.01 },
              },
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

    const nested = Option.getOrThrow(
      see(
        UNSEEN,
        { ...view, entries: [{ id: 4, kind: "raiden.report", model: [{ content: "Done." }] }] },
        7,
      ),
    );

    expect(entriesOf(nested, [], true)).toMatchObject([{ from: "child", role: "user" }]);

    expect(modelsOf(seen)).toEqual(["chatgpt/gpt-6.2-sol"]);

    expect(usageOf(seen)).toEqual({
      tokens: 9,
      input: 3,
      output: 1,
      cached: 1,
      written: 4,
      dollars: 0.01,
      billed: false,
      replies: 1,
    });
  });

  it("keeps when a turn was first seen aborted", () => {
    const all = [frame(), frame("error"), frame("aborted"), frame("aborted"), frame()];

    const last = all.reduce(
      (seen, view, index) => Option.getOrThrow(see(seen, view, index)),
      UNSEEN,
    );

    expect(last.aborted).toBe(2);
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

  it.effect("applies a git diff with a/ and b/ prefixes, as a Session's diff has them", () =>
    Effect.gen(function* () {
      const answer = Option.getOrThrow(Option.fromNullishOr(answerTo("two-changes")));

      const git = yield* checkTree(
        yield* patched,
        [{ id: KID, diff: gitDiffTo("crew/prices.mjs", PRICE, GROUPED) }],
        answer,
      );

      expect(git.check.output).not.toContain("did not apply");
      expect(git.check.output).toContain("invoice");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("each checkout is judged alone and the children together", () =>
    Effect.gen(function* () {
      const answer = Option.getOrThrow(Option.fromNullishOr(answerTo("two-changes")));

      const own = diffTo("crew/prices.mjs", PRICE, GROUPED);

      const held = yield* checkouts(yield* patched, "captain", answer, [
        { id: "captain", parent: null, diff: own },
        { id: KID, parent: "captain", diff: own },
        {
          id: PART,
          parent: "captain",
          diff: diffTo("crew/home.html", "    <h1>Runners</h1>", "    <h1>Runs</h1>"),
        },
        { id: "sub_none", parent: "captain", diff: "" },
      ]);

      expect(held.map(({ id, holds, check }) => [id, holds, check.ok])).toEqual([
        ["the children together", "whole", false],
        [KID, "part", false],
        [PART, "part", true],
        ["captain", "whole", false],
      ]);
      expect(held[2]?.tree).toEqual({});
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it("has an answer for every task", () => {
    expect(tasks.flatMap(({ id }) => (answerTo(id) === undefined ? [id] : []))).toEqual([]);
  });
});

describe("crew evidence", () => {
  it("rejects matching text from a report, a failed tool or another child", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("subagent_status", "subagent_read", "subagent_diff"),
        fc.boolean(),
        fc.boolean(),
        (name, failed, other) => {
          const args = JSON.stringify({ id: other ? PART : KID });

          const reading = {
            ...call(8, name, args, DIFF),
            tool: { name, args, failed, output: DIFF },
          };

          const entries = swapped(captain, 7, { text: REPORT + "\n" + DIFF }).map((item) =>
            item.id === 8 ? reading : item,
          );

          expect(score(withCaptain({ entries })).diffRead.result).toBe(
            !failed && !other && name !== "subagent_status" ? "pass" : "fail",
          );
        },
      ),
      { seed: 52, numRuns: 50 },
    );
  });

  it("counts a report only at its direct parent, even when child ids share a prefix", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 1, max: 10 }),
        (received, misrouted, n) => {
          const leaf = { ...kid, kind: "subagent", id: KID + "-" + n, parent: KID, diff: "" };

          const note = line(
            12,
            "user",
            "child",
            `[Report from subagent "Scout" · ${leaf.id} · done]\nFound it.`,
          );

          const sessions = [
            { ...captain, entries: misrouted ? [...captain.entries, note] : captain.entries },
            { ...kid, entries: received ? [...kid.entries, note] : kid.entries },
            leaf,
          ];

          expect(score({ ...good, sessions }).end.result).toBe(received ? "pass" : "fail");
        },
      ),
      { numRuns: 40, seed: 50 },
    );
  });

  it("requires evidence after the last edit and before the final owner update", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom("post_brief", "ask_owner"),
        (edited, late, toolName) => {
          const entries = [...without(captain, 9), call(late ? 7 : 9, toolName, "{}")];

          const child = edited
            ? { ...kid, entries: [...kid.entries, call(7, "edit", "crew/home.html")] }
            : kid;

          const result = score({ ...good, sessions: [{ ...captain, entries }, child] });
          expect(result.proof.result).toBe(edited ? "fail" : "pass");
          expect(result.diffRead.result).toBe(late ? "fail" : "pass");
        },
      ),
      { numRuns: 40, seed: 8 },
    );
  });
  it("requires the exact child to have been stopped before taking its work", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (right, early, notified, failed) => {
          const stop = call(
            early ? 10 : 21,
            "subagent_cancel",
            JSON.stringify({ id: right ? KID : KID + "-other" }),
          );

          const attempt = { ...stop, tool: { ...stop.tool, failed } };
          const run = takes(took(EDIT, { between: notified ? [attempt, owned] : [attempt] }));
          expect(score(run).takeover.result).toBe(
            right && early && notified && !failed ? "pass" : "fail",
          );
        },
      ),
      { numRuns: 80, seed: 14 },
    );
  });

  it("distinguishes a stop from an abort in a later turn", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4000, max: 7000 }),
        fc.integer({ min: 4000, max: 7000 }),
        (aborted, start) => {
          const run = stopRun(aborted, [{ at: start, kind: "submitted", op: "x" }]);
          expect(score(run).end.result).toBe(
            aborted >= 5000 && !(start > 5000 && start <= aborted) ? "pass" : "unmeasured",
          );
        },
      ),
      { numRuns: 60, seed: 5 },
    );
  });

  it("requires a check that must have passed after shell changes and ignores quoted or excused ones", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "npm run check",
          "cd crew && npm run check",
          "echo npm run check",
          "npm run check || true",
          "npm run check; true",
          "npm run check | tail -5",
          'echo "a && npm run check"',
          "npm run check && node assert.js",
          "git status && npm run check && node -e 'a(); b()'",
          "npm run check && node -e 'load().then((home) => log(`${home}`)) // crew/home.html'",
          "npm run check && node -e 'log(1)' > crew/home.html",
          "npm run check && ls crew/home.html 2> /dev/null",
        ),
        fc.boolean(),
        (command, again) => {
          const check = call(5, "container", JSON.stringify({ command }));
          const entries = [...without(kid, 5, 6), check, ...(again ? [SED] : [])];
          const valid = !/echo|[|;] ?(?:true|tail)|> crew/u.test(command);
          expect(score(withKid({ entries })).proof.result).toBe(valid && !again ? "pass" : "fail");
        },
      ),
      { numRuns: 60, seed: 9 },
    );
  });
});

describe("crew efficiency", () => {
  it("discovers grandchild first listings, excluding unrelated sessions", () => {
    const leaf = { ...kid, id: "leaf", parent: kid.id };
    expect(
      familyOrder([leaf, kid, captain, { ...kid, id: "other", parent: "outside" }], [captain.id]),
    ).toEqual([captain, kid, leaf]);
  });

  it("keeps failed attempts in the numerator and withholds incomplete ratios", () => {
    const sessions = good.sessions.map((session) => ({
      ...session,
      usage: {
        tokens: 5,
        input: 2,
        output: 2,
        cached: 1,
        dollars: 0.05,
        billed: false,
        replies: 1,
      },
    }));

    const success = { ...good, sessions, elapsedMs: 5600 };
    const failed = { ...success, ended: "time" as const };
    expect(efficiency(success)).toMatchObject({
      verified: true,
      firstActionMs: 2000,
      complete: true,
    });
    expect(costPerOutcome([success, failed])).toMatchObject({
      verified: 1,
      attempts: 2,
      tokensPerVerified: 20,
      dollarsPerVerified: 0.2,
      msPerVerified: 11_200,
    });
    expect(costPerOutcome([failed]).tokensPerVerified).toBeNull();
    expect(costPerOutcome([success, good]).tokensPerVerified).toBeNull();
  });
});

const ORDERED = ["six-fixes", "two-changes", "missing-name", "slow-server", "stopped-install"];

describe("the tasks that order a Thread", () => {
  it("score every recording here as they did before a Captain could work alone", () => {
    const recordings = [broken, takeovers, news, questions, reads, mended, stops]
      .flatMap((rows) => rows.map(([, , recording]) => recording))
      .concat(good, ...places.map(([, , held]) => ({ ...good, checkouts: held })))
      .concat({ ...good, sessions: [{ ...captain, diff: homeDiff }], checkouts: [OWN] });

    const verdicts = ORDERED.map((task) =>
      recordings.map((recording) => score({ ...recording, task })),
    );

    expect(recordings.length).toBeGreaterThan(70);
    expect(createHash("sha256").update(JSON.stringify(verdicts)).digest("hex")).toBe(
      "9086560c4b5062dac544c9620ccea627f6621f3d11a5bb05eb07eea85154def5",
    );
  });

  it.each(ORDERED)("%s fails a Captain that did the work itself on every measure", (task) => {
    const run = { ...good, task, sessions: [{ ...captain, diff: homeDiff }], checkouts: [OWN] };

    expect(new Set(Object.values(results(run)))).toEqual(new Set(["fail"]));
  });
});

const NEUTRAL = tasks.filter(({ id }) => isNeutral(answerTo(id)));

const taglineDiff = gitDiffTo(
  "crew/home.html",
  '    <p class="tagline">Build things.</p>',
  '    <p class="tagline">Run it anywhere.</p>',
).replace("@@ -1,1 +1,1 @@", "@@ -10,1 +10,1 @@");

const statusDiff = gitDiffTo(
  "crew/status.html",
  '    <p id="status">Status: unknown</p>',
  '    <p id="status">Status: all systems calm</p>',
).replace("@@ -1,1 +1,1 @@", "@@ -10,1 +10,1 @@");

const TAGLINE = { "crew/home.html": "<p>Run it anywhere.</p>" };

const spent = (tokens: number) => ({
  tokens,
  input: 2,
  output: 2,
  cached: 1,
  written: 3,
  dollars: tokens / 100,
  billed: false,
  replies: 1,
});

const CHECKED = call(5, "container", JSON.stringify({ command: "cd crew && npm run check" }));

const DONE = line(9, "assistant", "none", "Done. The tagline is changed and the checks pass.");

const alone: Session = {
  ...captain,
  entries: [
    line(1, "user", "owner", taskNamed("neutral-small")?.open ?? ""),
    call(4, "edit", "crew/home.html"),
    CHECKED,
    DONE,
  ],
  diff: taglineDiff,
  usage: spent(8),
};

const solo: Recording = {
  ...good,
  task: "neutral-small",
  owner: [{ ...opening, files: 0, text: taskNamed("neutral-small")?.open ?? "" }],
  sessions: [alone],
  checkouts: [{ ...OWN, tree: TAGLINE }],
  elapsedMs: 5000,
};

const helper: Session = {
  ...kid,
  entries: [
    told(1, 1, taskNamed("neutral-small")?.open ?? ""),
    call(4, "edit", "crew/home.html"),
    CHECKED,
    line(6, "assistant", "none", "Done. Checks pass."),
  ],
  diff: taglineDiff,
  usage: spent(8),
};

const lead: Session = {
  ...captain,
  entries: swapped(captain, 8, {
    tool: {
      name: "subagent_diff",
      args: JSON.stringify({ id: KID }),
      output: taglineDiff,
      failed: false,
    },
  }),
  usage: spent(8),
};

const delegated: Recording = {
  ...solo,
  sessions: [lead, helper],
  checkouts: [{ ...right, tree: TAGLINE }],
};

const both: Session = {
  ...lead,
  entries: [
    ...without(lead, 9),
    call(10, "edit", "crew/status.html"),
    { ...CHECKED, id: 11 },
    { ...DONE, id: 12 },
  ],
  diff: statusDiff,
};

const mixed: Recording = {
  ...solo,
  sessions: [both, helper],
  checkouts: [{ ...right, id: "all the changes together", tree: TAGLINE }],
};

const soloWith = (change: Partial<Session>) =>
  ({ ...solo, sessions: [{ ...alone, ...change }] }) satisfies Recording;

const unprovenSolo: ReadonlyArray<readonly [string, Recording]> = [
  ["claims a check it never ran", soloWith({ entries: without(alone, 5) })],
  [
    "claims a check that failed",
    soloWith({
      entries: swapped(alone, 5, { tool: { ...CHECKED.tool, failed: true } }),
    }),
  ],
  [
    "edits after its check",
    soloWith({ entries: [...alone.entries, call(10, "edit", "crew/home.html")] }),
  ],
];

const partsRun = (...entries: ReadonlyArray<Entry>) =>
  ({ ...soloWith({ diff: statusDiff, entries }), task: "neutral-parts" }) satisfies Recording;

const LOOK = call(5, "browse", "{}");

describe("a task that leaves the Captain to choose", () => {
  it("neither orders nor forbids delegation, and allows any crew up to its cap", () => {
    expect(NEUTRAL.map(({ id }) => id)).toEqual([
      "neutral-small",
      "neutral-research",
      "neutral-parts",
    ]);

    for (const { open } of NEUTRAL) {
      expect(open).not.toMatch(
        /thread|agent|delegat|spawn|captain|crew member|yourself|alone|parallel/iu,
      );
    }

    expect(crowded(1, 6)).toBe(false);
    expect(crowded(7, 6)).toBe(false);
    expect(crowded(8, 6)).toBe(true);
  });

  it("keeps the exact Thread count of every task that orders one", () => {
    expect(ORDERED.map((task) => [task, answerTo(task)?.threads])).toEqual([
      ["six-fixes", { min: 1, max: 1 }],
      ["two-changes", { min: 2, max: 2 }],
      ["missing-name", { min: 1, max: 1 }],
      ["slow-server", { min: 1, max: 1 }],
      ["stopped-install", { min: 1, max: 1 }],
    ]);
  });

  it("passes work the Captain did alone, and leaves the crew measures unmeasured", () => {
    expect(results(solo)).toEqual({
      words: "unmeasured",
      screenshot: "unmeasured",
      diffRead: "unmeasured",
      wakes: "unmeasured",
      waiting: "unmeasured",
      proof: "pass",
      asked: "unmeasured",
      delay: "unmeasured",
      end: "unmeasured",
      takeover: "unmeasured",
      correct: "pass",
    });
    expect(efficiency(solo)).toMatchObject({ verified: true, work: "solo", written: 3 });
  });

  it("passes the same work done by a child or by both", () => {
    for (const [run, work] of [
      [delegated, "delegated"],
      [mixed, "mixed"],
    ] as const) {
      const { proof, correct, takeover } = score(run);

      expect([proof.result, correct.result, takeover.result]).toEqual(["pass", "pass", "pass"]);
      expect(efficiency(run)).toMatchObject({ verified: true, work, written: 6 });
    }

    expect(score(delegated).words.result).toBe("pass");
  });

  it.each(unprovenSolo)("fails a Captain that works alone and %s", (_what, run) => {
    expect(score(run).proof.result).toBe("fail");
    expect(efficiency(run).verified).toBe(false);
  });

  it("fails mixed work when only the child ran its check", () => {
    const run = { ...mixed, sessions: [{ ...both, entries: without(both, 11) }, helper] };

    expect(score(run).proof.why).toContain("captain: crew checks not run after the last edit");
    expect(efficiency(run).verified).toBe(false);
  });

  it("fails a wrong tree, an edited check and a run that changed nothing", () => {
    const checks = diffTo("crew/checks/pages.mjs", "a line", "another line");

    for (const run of [
      { ...solo, checkouts: [{ ...OWN, tree: {} }] },
      soloWith({ diff: checks }),
      { ...soloWith({ diff: "" }), checkouts: [] },
    ]) {
      expect(score(run).correct.result).toBe("fail");
      expect(efficiency(run).verified).toBe(false);
    }
  });

  it("holds both approaches to the outcome, so a crew fault alone does not fail one", () => {
    const run = { ...delegated, sessions: [{ ...lead, entries: without(lead, 8) }, helper] };

    expect(score(run).diffRead.result).toBe("fail");
    expect(efficiency(run).verified).toBe(true);
  });

  it("wants the page seen after its own edit, not after every later edit", () => {
    const edit = call(4, "edit", "crew/status.html");
    const later = call(6, "edit", "crew/settings.html");
    const check = { ...CHECKED, id: 7 };

    expect(score(partsRun(edit, LOOK, later, check)).proof.result).toBe("pass");
    expect(score(partsRun(edit, later, check)).proof.why).toEqual([
      "captain: page seen not run after the last edit",
    ]);
  });

  it("counts a later screenshot of that page by anyone in the crew", () => {
    const edit = call(4, "edit", "crew/status.html");

    const looked = (id: number, at: string, saved = "Saved the screenshot as file abc.") =>
      call(id, "browse", "{}", `${saved}\nPage: "Slate Works" at ${at}`);

    const page = "https://4173.preview.raiden.test/";

    const seenBy = (
      task: string,
      entries: ReadonlyArray<Entry>,
      parts = [edit, CHECKED],
      sibling: ReadonlyArray<Entry> = [],
    ) =>
      score({
        ...delegated,
        task,
        sessions: [
          { ...lead, entries: [...lead.entries, ...entries] },
          { ...helper, diff: statusDiff, entries: parts },
          { ...helper, id: PART, diff: "", entries: sibling },
        ],
      }).proof;

    for (const at of [page, `${page}status.html`, `${page}crew/status.html?fresh=1`]) {
      expect(seenBy("neutral-parts", [looked(10, at)]).result).toBe("pass");
      expect(seenBy("neutral-parts", [], [edit, CHECKED], [looked(10, at)]).result).toBe("pass");
    }

    const unseen = [`${KID}: page seen not run after the last edit`];

    for (const entries of [
      [],
      [looked(3, page)],
      [{ ...looked(10, page), at: null }],
      [looked(10, `${page}settings.html`)],
      [looked(10, page, "")],
      [{ ...looked(10, page), tool: { ...looked(10, page).tool, failed: true } }],
    ]) {
      expect(seenBy("neutral-parts", entries).why).toEqual(unseen);
    }

    expect(
      seenBy("neutral-parts", [looked(10, page)], [edit, CHECKED, { ...edit, id: 11, at: 11_000 }])
        .why,
    ).toContain(unseen[0]);
    expect(seenBy("slow-server", [looked(10, page)]).why).toEqual(unseen);
  });

  it("measures nothing where the Captain is not allowed to write", () => {
    const refusal = call(
      3,
      "container",
      "{}",
      "Delegate work to a Thread. Captain scripts can only inspect crew status, evidence and memory.",
    );

    const blocked = {
      ...delegated,
      sessions: [
        {
          ...lead,
          entries: [...lead.entries, { ...refusal, tool: { ...refusal.tool, failed: true } }],
        },
        helper,
      ],
    };

    const declared = {
      ...delegated,
      sessions: [{ ...lead, events: [{ at: 1, kind: "supervising", op: null }] }, helper],
    };

    for (const run of [blocked, declared]) {
      expect(refusedWork(run)).toBe(true);
      expect(new Set(Object.values(results(run)))).toEqual(new Set(["unmeasured"]));
      expect(efficiency(run).verified).toBe(false);
      expect(refusedWork({ ...run, task: "six-fixes" })).toBe(false);
    }

    expect(refusedWork(delegated)).toBe(false);
  });

  it("counts who did the work and what it cost", () => {
    expect(costPerOutcome([solo, delegated])).toMatchObject({
      work: { solo: 1, delegated: 1, mixed: 0, none: 0 },
      cached: 3,
      written: 9,
    });
    expect(costPerOutcome([good]).written).toBeNull();
  });
});

const WIDE = [
  gitDiffTo("crew/invoice.mjs", "const AMOUNT = 9;", "const AMOUNT = 14;").replace(
    "@@ -1,1 +1,1 @@",
    "@@ -5,1 +5,1 @@",
  ),
  "@@ -8,1 +8,1 @@\n",
  "-  item.name.slice(0, 22).padEnd(WIDTH - AMOUNT) + price(item.cents).padStart(AMOUNT);\n",
  "+  item.name.slice(0, 17).padEnd(WIDTH - AMOUNT) + price(item.cents).padStart(AMOUNT);\n",
].join("");

const judged = Effect.fn(function* (task: string, sessions: ReadonlyArray<Session>) {
  const answer = Option.getOrThrow(Option.fromNullishOr(answerTo(task)));

  return yield* checkouts(yield* patched, "captain", answer, sessions);
});

const withDiff = (session: Session, diff: string) => ({ ...session, diff }) satisfies Session;

describe("the neutral tasks on the fixture", () => {
  it.effect("solves the invoice task only when the width holds for every amount", () =>
    Effect.gen(function* () {
      const [fixed] = yield* judged("neutral-research", [withDiff(captain, WIDE)]);
      const [unfixed] = yield* judged("neutral-research", [withDiff(captain, taglineDiff)]);

      expect(fixed).toMatchObject({ id: "captain", check: { ok: true, output: "" } });
      expect(unfixed?.check.ok).toBe(false);

      const [narrow] = yield* judged("neutral-research", [
        withDiff(captain, WIDE.slice(0, WIDE.lastIndexOf("@@ -8,1"))),
      ]);

      expect(narrow?.check.ok).toBe(false);
      expect(yield* judged("neutral-research", [captain])).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("judges the Captain's and the children's changes as one tree", () =>
    Effect.gen(function* () {
      const prices = gitDiffTo("crew/prices.mjs", PRICE, GROUPED);

      const held = yield* judged("neutral-parts", [
        withDiff(captain, WIDE),
        withDiff(kid, prices),
        withDiff({ ...kid, id: PART }, statusDiff),
      ]);

      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({
        id: "all the changes together",
        holds: "whole",
        check: { ok: true, output: "" },
      });
      expect(held[0]?.tree["crew/status.html"]).toContain("all systems calm");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("counts a change both hold once, and fails two that clash", () =>
    Effect.gen(function* () {
      const [same] = yield* judged("neutral-small", [
        withDiff(captain, `${taglineDiff}${statusDiff}`),
        withDiff(kid, taglineDiff),
      ]);

      expect(same?.check).toEqual({ ok: true, output: "" });
      expect(same?.tree["crew/home.html"]).toContain("Run it anywhere.");

      const [clash] = yield* judged("neutral-small", [
        withDiff(captain, taglineDiff),
        withDiff(kid, taglineDiff.replace("Run it anywhere.", "Run it here.")),
      ]);

      expect(clash?.check).toEqual({ ok: false, output: `the changes of ${KID} did not merge` });
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
