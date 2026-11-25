import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Schema } from "effect";
import { decide, fold, invariants, keep, owed, publish, reconcile, view } from "./fold.ts";
import type { Observed, Published, State } from "./state.ts";
import { Command, Decision, Event, Lock, Phase, Ship, Ui, initial } from "./state.ts";

type Step =
  | { readonly observed: Observed; readonly command: Command; readonly expect: string }
  | { readonly observed: Observed; readonly event: Event }
  | { readonly observed: Observed };

type Row = {
  readonly name: string;
  readonly protects: string;
  readonly steps: ReadonlyArray<Step>;
  readonly path: ReadonlyArray<string>;
};

const idle = { busy: false, answered: false, changes: false, ahead: false } satisfies Observed;
const busy = { ...idle, busy: true } satisfies Observed;
const answered = { ...idle, answered: true } satisfies Observed;
const changed = { ...answered, changes: true } satisfies Observed;
const edited = { ...idle, changes: true } satisfies Observed;
const unshipped = { ...answered, ahead: true } satisfies Observed;
const unconfigured = { ...idle, failure: "Provider is not configured: chatgpt" } satisfies Observed;

const blocked = {
  ...idle,
  failure: "<!DOCTYPE html><title>Unable to load site</title>",
} satisfies Observed;

const label = (decision: Decision) =>
  Decision.match(decision, {
    go: () => "go",
    append: () => "append",
    duplicate: () => "duplicate",
    wait: () => "wait",
    refuse: (refused) => `refuse:${refused.reason}`,
  });

const apply = (state: State, step: Step) => {
  if ("command" in step) {
    const decision = decide(state, step.observed, step.command);

    const next = Decision.guards.append(decision) ? decision.events.reduce(fold, state) : state;

    return { state: next, decision: label(decision) };
  }

  return { state: "event" in step ? fold(state, step.event) : state, decision: undefined };
};

const play = (state: State, steps: ReadonlyArray<Step>) => {
  let current = state;
  const path: Array<string> = [];
  const uis: Array<Ui> = [];

  for (const step of steps) {
    const result = apply(current, step);

    if ("command" in step) {
      expect(result.decision, `${step.command._tag}`).toBe(step.expect);
    }

    current = result.state;
    expect(invariants(current)).toEqual([]);
    const ui = view(current, step.observed);
    uis.push(ui);
    path.push(ui._tag);
  }

  return { state: current, path, uis };
};

const cmd = (command: Command, expected: string, observed: Observed = idle) =>
  ({ observed, command, expect: expected }) satisfies Step;

const on = (event: Event, observed: Observed = idle) => ({ observed, event }) satisfies Step;

const see = (observed: Observed) => ({ observed }) satisfies Step;

const create = Command.cases.create.make({ repo: "acme/app", branch: "main", key: "c1" });
const prompt = { text: "fix the login bug", operationId: "m0" };
const createWithPrompt = Command.cases.create.make({ ...create, prompt });
const cloned = Event.cases.cloned.make({ head: "h1", defaultBranch: "main" });
const turnEnded = (operationId: string) => Event.cases.turn_ended.make({ operationId });
const drained = (operationId: string) => Event.cases.drained.make({ operationId });
const rerun = (key: string) => Command.cases.rerun.make({ key });
const submit = (key: string) => Command.cases.submit.make({ key });
const write = Command.cases.write.make({});
const exec = (id: string) => Command.cases.exec.make({ exec: id, command: "npm test" });
const serve = Command.cases.serve.make({ command: "pnpm dev --port 5173" });
const preview = Command.cases.preview.make({});
const restart = Command.cases.sandbox.make({ action: "restart" });
const stop = Command.cases.stop.make({});
const setModel = Command.cases.set_model.make({ model: "workers-ai/llama" });
const choices = [{ label: "Copy it" }, { label: "Write it anew", detail: "Slower" }];
const colour = { question: "Which colour?", why: "Both fit.", options: choices };

const ask = (call: string, question = "Which colour?") =>
  Command.cases.ask.make({ call, asked: { ...colour, question } });

const posed = (call: string) => Event.cases.asked.make({ call, asked: colour });
const answeredBy = (call: string) => Event.cases.answered.make({ call });
const waiting = Ui.cases.waiting.make({ question: "Which colour?", options: choices });
const remove = (key: string) => Command.cases.delete.make({ key });

const ended = (id: string, outcome: "pulled" | "lost") =>
  Event.cases.exec_ended.make({ exec: id, outcome });

const ship = (key: string) => Command.cases.ship.make({ key });
const shipWith = (key: string) => Command.cases.ship_with.make({ key, ...words, was: "a" });
const asked = (key: string, was: string) => Event.cases.ship_asked.make({ key, was });
const words = { title: "Fix login", body: "It logs in." };
const worded = (key: string) => Event.cases.ship_worded.make({ key, ...words });
const described = (key: string) => Event.cases.ship_described.make({ key });
const committed = (key: string) => Event.cases.ship_committed.make({ key, head: "h2" });
const pr = { number: 12, url: "https://github.com/acme/app/pull/12", head: "h2" };
const opened = (key: string) => Event.cases.ship_opened.make({ key, pr });

const linkedPr = (number: number) => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  head: "h3",
});

const link = (key: string, number = 34) =>
  Command.cases.link_pr.make({ key, pr: linkedPr(number) });

const linked = (key: string, number = 34) =>
  Event.cases.pr_linked.make({ key, pr: linkedPr(number) });

const mergedPr = (key: string) =>
  Event.cases.pr_linked.make({ key, pr: { ...linkedPr(34), merged: true } });

const prAction = Command.cases.pr.make({});
const merge = Command.cases.merge.make({});
const pull = (key: string) => Command.cases.pull.make({ key, machine: "mbp" });
const pulledAt = (key: string) => Event.cases.pulled.make({ key, head: "h2" });

const push = (key: string, from: string, hash: string) =>
  Command.cases.push.make({ key, pull: from, hash });

const pushed = (key: string) => Event.cases.pushed.make({ key, head: "h9" });
const reclaim = (key: string) => Command.cases.reclaim.make({ key });
const woke = (running: boolean) => Event.cases.woke.make({ busy: running });
const recovered = Event.cases.recovered.make({});
const purged = Event.cases.purged.make({});
const fork = (id: string) => Command.cases.fork.make({ fork: id });
const forkEnded = (id: string) => Event.cases.fork_ended.make({ fork: id });

const forked = Event.cases.forked.make({
  repo: "acme/app",
  branch: "raiden/f1",
  defaultBranch: "main",
  base: "h1",
  key: "fork:f1",
  forkedFrom: "parent",
});

const pullDown = (key: string, observed: Observed = idle) => [
  cmd(pull(key), "append", observed),
  on(committed(key)),
  on(pulledAt(key)),
];

const ready = fold(apply(initial, cmd(create, "append")).state, cloned);

const pulledFrom = (from: State) =>
  pullDown("p1").reduce((state, step) => apply(state, step).state, from);

const pulledDown = pulledFrom(ready);

const rows: ReadonlyArray<Row> = [
  {
    name: "create and clone",
    protects: "binding is written once",
    steps: [cmd(create, "append"), on(cloned)],
    path: ["cloning", "ready"],
  },
  {
    name: "first prompt survives the clone",
    protects: "the prompt has a durable owner until pi accepts it",
    steps: [
      cmd(createWithPrompt, "append"),
      on(cloned),
      cmd(pull("p1"), "refuse:busy"),
      on(drained("other")),
      on(drained("m0"), busy),
      on(turnEnded("m0"), answered),
    ],
    path: ["cloning", "running_turn", "running_turn", "running_turn", "running_turn", "settled"],
  },
  {
    name: "first prompt kept through a failed clone",
    protects: "retry keeps the prompt; nothing is sent without a tree",
    steps: [
      cmd(createWithPrompt, "append"),
      on(Event.cases.clone_failed.make({ reason: "timeout", retryable: true })),
      cmd(Command.cases.retry_clone.make({ key: "r1" }), "append"),
      on(cloned),
      on(drained("m0"), busy),
    ],
    path: ["cloning", "error", "cloning", "running_turn", "running_turn"],
  },
  {
    name: "a question waits for the owner, through a child's report",
    protects: "only the owner's message clears the question",
    steps: [
      cmd(submit("m1"), "append", busy),
      cmd(ask("q1"), "append", busy),
      on(turnEnded("m1"), answered),
      on(Event.cases.submitted.make({ operationId: "subagent-report:child:1" }), busy),
      on(turnEnded("subagent-report:child:1"), answered),
      cmd(submit("m2"), "append", busy),
      on(answeredBy("q1"), busy),
      on(turnEnded("m2"), answered),
    ],
    path: [
      "running_turn",
      "running_turn",
      "waiting",
      "running_turn",
      "waiting",
      "running_turn",
      "running_turn",
      "settled",
    ],
  },
  {
    name: "a newer question replaces an open one",
    protects: "an answer clears the question it was sent to, and a replayed call asks once",
    steps: [
      cmd(ask("q1"), "append", busy),
      cmd(ask("q1"), "duplicate", busy),
      cmd(ask("q2"), "append", busy),
      on(answeredBy("q1"), answered),
      on(answeredBy("q2"), answered),
      cmd(ask("q1", "Which size?"), "append", answered),
    ],
    path: ["running_turn", "running_turn", "running_turn", "waiting", "settled", "waiting"],
  },
  {
    name: "a question stays open through a ship, and none is asked while its words are written",
    protects: "a question can't end the turn that writes the pull request",
    steps: [
      on(posed("q1"), changed),
      cmd(ship("s1"), "append", changed),
      cmd(ask("q1"), "duplicate", changed),
      cmd(ask("q2"), "refuse:locked", changed),
      on(described("s1"), changed),
      on(committed("s1"), answered),
      on(opened("s1"), answered),
    ],
    path: ["waiting", "shipping", "shipping", "shipping", "shipping", "shipping", "waiting"],
  },
  {
    name: "a question stays open through a pull",
    protects: "leaving for a machine answers nothing",
    steps: [
      on(posed("q1"), answered),
      ...pullDown("p1"),
      cmd(ask("q2"), "refuse:pulled"),
      cmd(reclaim("t1"), "append", answered),
    ],
    path: ["waiting", "shipping", "shipping", "pulled", "pulled", "waiting"],
  },
  {
    name: "pull with an undrained prompt under a container command",
    protects: "a pending first prompt counts as a running turn (minimized from the property test)",
    steps: [
      cmd(createWithPrompt, "append"),
      on(cloned),
      cmd(exec("x"), "append"),
      cmd(pull("p1"), "refuse:busy"),
    ],
    path: ["cloning", "running_turn", "running_command", "running_command"],
  },
  {
    name: "clone fails, retry clones",
    protects: "retry key applied once",
    steps: [
      cmd(create, "append"),
      on(Event.cases.clone_failed.make({ reason: "repository not found", retryable: true })),
      cmd(Command.cases.retry_clone.make({ key: "r1" }), "append"),
      cmd(Command.cases.retry_clone.make({ key: "r1" }), "duplicate"),
      on(cloned),
    ],
    path: ["cloning", "error", "cloning", "cloning", "ready"],
  },
  {
    name: "create again: same binding is a duplicate, another is a conflict",
    protects: "one binding per session",
    steps: [
      cmd(create, "append"),
      cmd(Command.cases.create.make({ ...create, key: "c2" }), "duplicate"),
      cmd(Command.cases.create.make({ ...create, branch: "dev", key: "c3" }), "refuse:conflict"),
    ],
    path: ["cloning", "cloning", "cloning"],
  },
  {
    name: "phone and laptop submit together",
    protects: "I3: raiden admits both, pi runs one and queues the other",
    steps: [
      cmd(create, "append"),
      on(cloned),
      cmd(submit("phone"), "append"),
      see(busy),
      cmd(submit("laptop"), "append", busy),
      on(turnEnded("phone"), busy),
      on(turnEnded("laptop"), answered),
    ],
    path: [
      "cloning",
      "ready",
      "running_turn",
      "running_turn",
      "running_turn",
      "running_turn",
      "settled",
    ],
  },
  {
    name: "retry after a dropped socket",
    protects: "I3: same operationId reaches pi, which answers accepted: false",
    steps: [
      cmd(submit("m1"), "append"),
      see(busy),
      cmd(submit("m1"), "go", busy),
      on(turnEnded("m1"), answered),
    ],
    path: ["running_turn", "running_turn", "running_turn", "settled"],
  },
  {
    name: "submit while cloning",
    protects: "no turn without a Workspace",
    steps: [cmd(create, "append"), cmd(submit("m1"), "refuse:not_ready")],
    path: ["cloning", "cloning"],
  },
  {
    name: "turn runs a container command",
    protects: "I2: the command holds the Workspace",
    steps: [
      see(busy),
      cmd(exec("x"), "append", busy),
      cmd(write, "wait", busy),
      on(ended("x", "pulled"), busy),
      cmd(write, "go", busy),
      see(answered),
    ],
    path: [
      "running_turn",
      "running_command",
      "running_command",
      "running_turn",
      "running_turn",
      "settled",
    ],
  },
  {
    name: "DO write during a container command",
    protects: "I2: writes, a second exec and ship wait or refuse",
    steps: [
      cmd(exec("x"), "append", busy),
      cmd(write, "wait", busy),
      cmd(exec("y"), "wait", busy),
      cmd(ship("s1"), "refuse:locked"),
      on(ended("x", "pulled"), busy),
    ],
    path: [
      "running_command",
      "running_command",
      "running_command",
      "running_command",
      "running_turn",
    ],
  },
  {
    name: "dev server and preview beside a container command",
    protects: "a push for serve or preview never lands under a command's copy",
    steps: [
      cmd(exec("x"), "append", busy),
      cmd(serve, "wait", busy),
      cmd(preview, "wait", busy),
      cmd(restart, "refuse:locked", busy),
      on(ended("x", "pulled"), busy),
      cmd(serve, "go", busy),
      cmd(preview, "go", busy),
      cmd(restart, "go", busy),
    ],
    path: [
      "running_command",
      "running_command",
      "running_command",
      "running_command",
      "running_turn",
      "running_turn",
      "running_turn",
      "running_turn",
    ],
  },
  {
    name: "container killed mid-command",
    protects: "I2/I1: lost pull-back frees the lock, Workspace unchanged",
    steps: [cmd(exec("x"), "append", busy), on(ended("x", "lost"), busy), cmd(write, "go", busy)],
    path: ["running_command", "running_turn", "running_turn"],
  },
  {
    name: "redeploy mid-turn",
    protects: "I1/I3: pi resumes its own run",
    steps: [see(busy), on(woke(true), busy), on(recovered, busy), see(answered)],
    path: ["running_turn", "resuming", "running_turn", "settled"],
  },
  {
    name: "redeploy mid-container-command",
    protects: "I2: the lock survives restart until reconcile pulls once",
    steps: [
      cmd(exec("x"), "append", busy),
      on(woke(true), busy),
      cmd(write, "wait", busy),
      on(recovered, busy),
      on(ended("x", "pulled"), busy),
      on(recovered, busy),
    ],
    path: ["running_command", "resuming", "resuming", "resuming", "resuming", "running_turn"],
  },
  {
    name: "ChatGPT token lost mid-turn, sign in, continue",
    protects: "I4: the turn fails as model_error; continue reruns it",
    steps: [
      see(busy),
      see(unconfigured),
      cmd(submit("m1"), "append", unconfigured),
      see(busy),
      on(turnEnded("m1"), answered),
    ],
    path: ["running_turn", "error", "running_turn", "running_turn", "settled"],
  },
  {
    name: "ship opens a PR",
    protects: "I5: commit holds the lock, push goes to raiden/<session>",
    steps: [
      cmd(ship("s1"), "append", edited),
      cmd(write, "wait", changed),
      on(committed("s1"), changed),
      on(opened("s1")),
      cmd(ship("s1"), "duplicate"),
      see(changed),
      see(unshipped),
    ],
    path: ["shipping", "shipping", "shipping", "pr_open", "pr_open", "settled", "settled"],
  },
  {
    name: "the agent writes the pull request before the commit",
    protects:
      "nothing writes, runs or ships while it writes; a message waits; the words reach the PR",
    steps: [
      cmd(ship("s1"), "append", changed),
      see(busy),
      cmd(write, "refuse:locked", busy),
      cmd(exec("e1"), "refuse:locked", busy),
      cmd(serve, "go", busy),
      cmd(rerun("m1"), "refuse:locked", unconfigured),
      cmd(ship("s2"), "refuse:locked", changed),
      cmd(pull("p1"), "refuse:locked", changed),
      cmd(Command.cases.pr.make({}), "refuse:locked", changed),
      cmd(submit("m1"), "append", busy),
      on(Event.cases.exec_started.make({ exec: "e1", command: "npm test" }), busy),
      on(worded("s1"), busy),
      on(described("s1"), busy),
      cmd(write, "wait", busy),
      on(committed("s1"), busy),
      on(opened("s1"), busy),
      on(turnEnded("m1")),
      cmd(ship("s1"), "duplicate"),
    ],
    path: [
      ...Array.from({ length: 12 }, () => "shipping"),
      ...Array.from({ length: 4 }, () => "running_turn"),
      "pr_open",
      "pr_open",
    ],
  },
  {
    name: "stop while the agent writes the pull request",
    protects: "nothing was committed or pushed, and a new ship may start",
    steps: [
      cmd(ship("s1"), "append", changed),
      on(Event.cases.ship_failed.make({ key: "s1", reason: "interrupted" }), changed),
      on(worded("s1"), changed),
      on(described("s1"), changed),
      cmd(ship("s2"), "append", changed),
    ],
    path: ["shipping", "error", "error", "error", "shipping"],
  },
  {
    name: "redeploy while the agent writes the pull request",
    protects: "the turn resumes, and the pull request is written once",
    steps: [
      cmd(ship("s1"), "append", changed),
      on(Event.cases.woke.make({ busy: true }), busy),
      on(Event.cases.recovered.make({}), busy),
      on(described("s1"), changed),
    ],
    path: ["shipping", "resuming", "shipping", "shipping"],
  },
  {
    name: "push rejected by the proxy",
    protects: "I5: failure is recorded, a new ship may start",
    steps: [
      cmd(ship("s1"), "append", edited),
      on(committed("s1"), changed),
      on(Event.cases.ship_failed.make({ key: "s1", reason: "refused" }), changed),
      cmd(ship("s2"), "append", edited),
    ],
    path: ["shipping", "shipping", "error", "shipping"],
  },
  {
    name: "ship while a turn runs",
    protects: "ship commits a settled tree",
    steps: [cmd(ship("s1"), "refuse:busy", busy)],
    path: ["running_turn"],
  },
  {
    name: "ship right after a submit, before pi reports the turn",
    protects: "the logged turn, not the mirrored transcript, makes ship wait",
    steps: [
      cmd(submit("m1"), "append", changed),
      cmd(ship("s1"), "refuse:busy", changed),
      cmd(pull("p1"), "refuse:busy", changed),
      on(turnEnded("m1"), changed),
      cmd(ship("s1"), "append", edited),
    ],
    path: ["running_turn", "running_turn", "running_turn", "settled", "shipping"],
  },
  {
    name: "ship right after the first prompt drains",
    protects: "the drained prompt stays a running turn until pi ends it",
    steps: [
      cmd(createWithPrompt, "append"),
      on(cloned),
      on(drained("m0"), changed),
      cmd(ship("s1"), "refuse:busy", changed),
      on(turnEnded("m0"), changed),
      cmd(ship("s1"), "append", edited),
    ],
    path: ["cloning", "running_turn", "running_turn", "running_turn", "settled", "shipping"],
  },
  {
    name: "ship with nothing to ship",
    protects: "ship refuses a clean tree; pull still hands the branch over",
    steps: [
      cmd(ship("s1"), "refuse:no_changes"),
      cmd(ship("s1"), "refuse:no_changes", answered),
      cmd(ship("s1"), "append", { ...idle, ahead: true }),
      on(committed("s1"), unshipped),
      on(opened("s1"), answered),
      cmd(ship("s2"), "refuse:no_changes", answered),
      cmd(ship("s2"), "append", edited),
      on(committed("s2"), answered),
      on(opened("s2"), answered),
      cmd(pull("p1"), "append", answered),
    ],
    path: [
      "ready",
      "settled",
      "shipping",
      "shipping",
      "pr_open",
      "pr_open",
      "shipping",
      "shipping",
      "pr_open",
      "shipping",
    ],
  },
  {
    name: "submit while ship pushes",
    protects: "a message sent while shipping is taken; its turn writes only after the commit",
    steps: [
      cmd(ship("s1"), "append", edited),
      cmd(submit("m2"), "append", changed),
      cmd(write, "wait", busy),
      on(committed("s1"), busy),
      cmd(write, "go", busy),
      cmd(submit("m3"), "append", busy),
      on(opened("s1"), busy),
    ],
    path: ["shipping", ...Array.from({ length: 6 }, () => "running_turn")],
  },
  {
    name: "submit while a pull pushes",
    protects: "no turn runs on a branch that is moving to a machine",
    steps: [
      cmd(pull("p1"), "append", edited),
      cmd(submit("m2"), "refuse:locked", changed),
      on(committed("p1"), changed),
      cmd(submit("m2"), "refuse:locked", changed),
      on(Event.cases.submitted.make({ operationId: "m2" }), changed),
      on(pulledAt("p1")),
    ],
    path: ["shipping", "shipping", "shipping", "shipping", "shipping", "pulled"],
  },
  {
    name: "pull while a turn runs",
    protects: "I6: one writer",
    steps: [cmd(pull("p1"), "refuse:busy", busy)],
    path: ["running_turn"],
  },
  {
    name: "pull carries unshipped files",
    protects: "I6: pull commits and pushes the branch before the laptop takes it",
    steps: [
      cmd(pull("p1"), "append", changed),
      cmd(write, "wait", changed),
      on(pulledAt("p1"), changed),
      on(committed("p1"), changed),
      on(opened("p1")),
      on(pulledAt("p1")),
    ],
    path: ["shipping", "shipping", "shipping", "shipping", "shipping", "pulled"],
  },
  {
    name: "pull twice",
    protects: "I6: one pull holds the session",
    steps: [
      cmd(pull("p1"), "append", answered),
      cmd(pull("p1"), "duplicate"),
      on(committed("p1")),
      on(pulledAt("p1")),
      cmd(pull("p2"), "refuse:already_pulled"),
      cmd(submit("m1"), "refuse:pulled"),
      cmd(write, "refuse:pulled"),
      cmd(setModel, "refuse:pulled"),
    ],
    path: ["shipping", "shipping", "shipping", "pulled", "pulled", "pulled", "pulled", "pulled"],
  },
  {
    name: "pull push fails",
    protects: "I6: the session stays in the cloud and the pull can be retried",
    steps: [
      cmd(pull("p1"), "append"),
      on(committed("p1")),
      on(Event.cases.ship_failed.make({ key: "p1", reason: "rejected" })),
      cmd(pull("p1"), "duplicate"),
      cmd(pull("p2"), "append"),
    ],
    path: ["shipping", "shipping", "error", "error", "shipping"],
  },
  {
    name: "push after the web took the session back and ran a turn",
    protects: "I6: Take back fences the laptop's pull id",
    steps: [
      ...pullDown("p1"),
      cmd(reclaim("t1"), "append"),
      cmd(submit("m3"), "append"),
      on(turnEnded("m3"), answered),
      cmd(push("u1", "p1", "a"), "refuse:stale", answered),
    ],
    path: ["shipping", "shipping", "pulled", "ready", "running_turn", "settled", "settled"],
  },
  {
    name: "push matching the pull imports once",
    protects: "I6: one import per pull and payload, settled on the same DO",
    steps: [
      ...pullDown("p1"),
      cmd(push("u1", "p1", "a"), "append"),
      cmd(push("u1", "p1", "a"), "duplicate"),
      cmd(push("u2", "p1", "a"), "duplicate"),
      cmd(push("u3", "p1", "b"), "refuse:locked"),
      cmd(reclaim("t1"), "refuse:locked"),
      on(pushed("u9")),
      on(pushed("u1")),
      cmd(push("u1", "p1", "a"), "duplicate"),
    ],
    path: [
      "shipping",
      "shipping",
      "pulled",
      "pulled",
      "pulled",
      "pulled",
      "pulled",
      "pulled",
      "pulled",
      "ready",
      "ready",
    ],
  },
  {
    name: "second tab reconnects",
    protects: "the snapshot is a function of state, no transition",
    steps: [see(busy), see(busy)],
    path: ["running_turn", "running_turn"],
  },
  {
    name: "exec while ship commits",
    protects: "I2: the commit is an exclusive holder",
    steps: [
      cmd(ship("s1"), "append", edited),
      cmd(exec("x"), "wait", changed),
      on(committed("s1"), changed),
      cmd(exec("x"), "append", busy),
    ],
    path: ["shipping", "shipping", "shipping", "running_command"],
  },
  {
    name: "redeploy during the ship commit",
    protects: "I2: the commit job reruns on wake, before reconcile, and the ship goes on",
    steps: [
      cmd(ship("s1"), "append", edited),
      on(woke(false), changed),
      on(committed("s1"), changed),
      on(recovered, changed),
      on(opened("s1")),
    ],
    path: ["shipping", "resuming", "resuming", "shipping", "pr_open"],
  },
  {
    name: "redeploy while ship pushes",
    protects: "a lock-free push is still owed after a restart",
    steps: [
      cmd(ship("s1"), "append", edited),
      on(committed("s1"), changed),
      on(woke(false)),
      on(recovered),
      on(opened("s1")),
    ],
    path: ["shipping", "shipping", "resuming", "shipping", "pr_open"],
  },
  {
    name: "redeploy during the clone",
    protects: "a cut clone runs again by itself, and one cut every time is a retryable failure",
    steps: [
      cmd(create, "append"),
      on(woke(false)),
      on(woke(false)),
      on(woke(false)),
      cmd(Command.cases.retry_clone.make({ key: "r1" }), "append"),
    ],
    path: ["cloning", "cloning", "cloning", "error", "cloning"],
  },
  {
    name: "pull while ship pushes",
    protects: "I6: the cloud finishes its ship first",
    steps: [
      cmd(ship("s1"), "append", edited),
      on(committed("s1")),
      cmd(pull("p1"), "refuse:locked"),
    ],
    path: ["shipping", "shipping", "shipping"],
  },
  {
    name: "stop, then delete",
    protects: "delete is terminal and purges once",
    steps: [
      cmd(stop, "go", busy),
      cmd(exec("x"), "append", busy),
      cmd(remove("d1"), "append", busy),
      cmd(submit("m1"), "refuse:deleted"),
      cmd(stop, "refuse:deleted"),
      cmd(remove("d2"), "duplicate"),
      on(ended("x", "lost")),
      on(purged),
      cmd(Command.cases.retry_clone.make({ key: "r1" }), "refuse:deleted"),
    ],
    path: [
      "running_turn",
      "running_command",
      "deleted",
      "deleted",
      "deleted",
      "deleted",
      "deleted",
      "deleted",
      "deleted",
    ],
  },
];

const fresh = new Set([
  "create and clone",
  "first prompt survives the clone",
  "first prompt kept through a failed clone",
  "pull with an undrained prompt under a container command",
  "clone fails, retry clones",
  "create again: same binding is a duplicate, another is a conflict",
  "phone and laptop submit together",
  "submit while cloning",
  "redeploy during the clone",
  "ship right after the first prompt drains",
]);

describe("session scenarios", () => {
  for (const row of rows) {
    it(`${row.name} (${row.protects})`, () => {
      expect(play(fresh.has(row.name) ? initial : ready, row.steps).path).toEqual(row.path);
    });
  }

  it("records the pushed head as the new base", () => {
    const { state } = play(ready, [
      ...pullDown("p1"),
      cmd(push("u1", "p1", "a"), "append"),
      on(pushed("u1")),
    ]);

    expect(Phase.guards.ready(state.phase) && state.phase.base).toBe("h9");
  });

  it("a ship carries the words it was given to the commit and the push", () => {
    const written = [asked("s1", "digest"), worded("s1"), described("s1")].reduce(
      fold,
      play(ready, [cmd(ship("s1"), "append", changed)]).state,
    );

    const draft = { words, was: "digest" };

    expect(Phase.guards.ready(written.phase) && written.phase.lock).toEqual(
      Lock.cases.commit.make({ ship: "s1", ...draft }),
    );
    expect(owed(written)).toEqual(["commit"]);

    const { phase } = fold(written, committed("s1"));

    expect(Phase.guards.ready(phase) && phase.ship).toEqual(
      Ship.cases.pushing.make({ ship: "s1", head: "h2", ...draft }),
    );
  });

  it("a pull moves the base to the pushed head and names the machine", () => {
    const { state, uis } = play(ready, pullDown("p1", changed));

    expect(Phase.guards.pulled(state.phase) && state.phase.base).toBe("h2");
    expect(uis.at(-1)).toEqual(Ui.cases.pulled.make({ machine: "mbp" }));
  });

  it("the UI carries the command, the PR number and the failure kind", () => {
    const { uis } = play(ready, [
      cmd(exec("x"), "append", busy),
      on(ended("x", "pulled")),
      cmd(ship("s1"), "append", edited),
      on(committed("s1")),
      on(opened("s1")),
      see(unconfigured),
      see(blocked),
    ]);

    expect(uis[0]).toEqual(Ui.cases.running_command.make({ command: "npm test" }));
    expect(uis[4]).toEqual(Ui.cases.pr_open.make({ number: 12 }));
    expect(uis[5]).toEqual(Ui.cases.error.make({ cause: "sign_in", detail: unconfigured.failure }));
    expect(uis[6]).toEqual(
      Ui.cases.error.make({ cause: "blocked", detail: "ChatGPT blocked this request" }),
    );
  });

  it("reruns only an idle session whose last run failed", () => {
    const failing = { ...idle, failure: "boom" };

    const { uis } = play(ready, [
      cmd(rerun("r1"), "refuse:not_failed", answered),
      cmd(rerun("r1"), "refuse:busy", { ...failing, busy: true }),
      cmd(rerun("r1"), "append", failing),
      cmd(rerun("r1"), "go", failing),
      cmd(rerun("r2"), "refuse:busy", failing),
      on(turnEnded("r1")),
    ]);

    expect(uis[2]).toEqual(Ui.cases.running_turn.make({}));
  });

  it("names why the backup route failed on a blocked request", () => {
    const detail = "403 ChatGPT blocked this request, and the backup route failed: no image";

    const { uis } = play(ready, [see({ ...idle, failure: detail })]);

    expect(uis[0]).toEqual(Ui.cases.error.make({ cause: "blocked", detail }));
  });

  it("offers Ship on a dirty tree, Push update once a PR is open, and nothing when clean", () => {
    const { uis } = play(ready, [
      see(answered),
      see(changed),
      see(unshipped),
      cmd(ship("s1"), "append", edited),
      on(committed("s1"), changed),
      on(opened("s1"), answered),
      see(changed),
      see({ ...changed, failure: "boom" }),
      on(Event.cases.woke.make({ busy: false }), changed),
    ]);

    const failedClone = play(initial, [
      cmd(create, "append"),
      on(Event.cases.clone_failed.make({ reason: "x", retryable: true }), changed),
    ]).uis;

    const failedShip = play(ready, [
      cmd(ship("s1"), "append", edited),
      on(Event.cases.ship_failed.make({ key: "s1", reason: "refused" }), changed),
    ]).uis;

    expect(uis.slice(0, 3)).toStrictEqual([
      Ui.cases.settled.make({}),
      Ui.cases.settled.make({ ship: "ship" }),
      Ui.cases.settled.make({ ship: "ship" }),
    ]);
    expect(uis[5]).toStrictEqual(Ui.cases.pr_open.make({ number: 12 }));
    expect(uis[6]).toStrictEqual(Ui.cases.settled.make({ ship: "update" }));
    expect(uis[7]).toStrictEqual(
      Ui.cases.error.make({ cause: "run", detail: "boom", ship: "update" }),
    );
    expect(uis[8]).toStrictEqual(Ui.cases.settled.make({ ship: "update" }));
    expect(failedClone.at(-1)).toStrictEqual(Ui.cases.error.make({ cause: "clone", detail: "x" }));
    expect(failedShip.at(-1)).toStrictEqual(
      Ui.cases.error.make({ cause: "ship", detail: "refused", ship: "ship" }),
    );
  });

  it("shows an open question under a failure and over an open PR, and still offers Ship", () => {
    const { uis } = play(fold(ready, posed("q1")), [
      see(answered),
      see(changed),
      see({ ...answered, failure: "boom" }),
      see(busy),
      on(linked("l1"), answered),
      see(changed),
    ]);

    expect(uis).toStrictEqual([
      waiting,
      Ui.cases.waiting.make({ ...waiting, ship: "ship" }),
      Ui.cases.error.make({ cause: "run", detail: "boom" }),
      Ui.cases.running_turn.make({}),
      waiting,
      Ui.cases.waiting.make({ ...waiting, ship: "update" }),
    ]);
  });

  it("links a PR once, never while a ship holds the lock, and gates PR actions on it", () => {
    const { state, uis } = play(ready, [
      cmd(prAction, "refuse:no_pr", answered),
      cmd(link("l1"), "append", answered),
      cmd(link("l1"), "duplicate", answered),
      cmd(link("l2"), "duplicate", answered),
      cmd(prAction, "go", answered),
      cmd(ship("s1"), "append", edited),
      cmd(link("l3", 35), "refuse:locked", changed),
      cmd(prAction, "refuse:locked", changed),
    ]);

    expect(uis[1]).toStrictEqual(Ui.cases.pr_open.make({ number: 34 }));
    expect(Phase.guards.ready(state.phase) && state.phase.pr?.number).toBe(34);
    expect(decide(initial, idle, link("l4"))).toStrictEqual(
      decide(initial, idle, Command.cases.ship.make({ key: "l4" })),
    );
  });

  it("a ship that brings its own words asks the agent for none and shows what it is doing", () => {
    const { state, uis } = play(ready, [
      cmd(shipWith("s1"), "refuse:no_changes", answered),
      cmd(shipWith("s1"), "append", changed),
      cmd(shipWith("s1"), "duplicate", changed),
      cmd(shipWith("s2"), "refuse:locked", changed),
      cmd(merge, "refuse:locked", changed),
    ]);

    expect(Phase.guards.ready(state.phase) && state.phase.lock).toEqual(
      Lock.cases.commit.make({ ship: "s1", words, was: "a" }),
    );
    expect(uis[1]).toStrictEqual(Ui.cases.shipping.make({ stage: "sending" }));
    expect(play(ready, [cmd(ship("s1"), "append", changed)]).uis[0]).toStrictEqual(
      Ui.cases.shipping.make({ stage: "writing" }),
    );
    expect(owed(state)[0]).toBe("commit");
  });

  it("shows a merged PR as merged once, then ships the next change as a new one", () => {
    const { uis } = play(ready, [
      cmd(merge, "refuse:no_pr", answered),
      on(linked("l1"), answered),
      cmd(merge, "go", answered),
      on(mergedPr("m1"), answered),
      on(linked("l2"), answered),
      see(changed),
    ]);

    expect(uis.slice(1)).toStrictEqual([
      Ui.cases.pr_open.make({ number: 34 }),
      Ui.cases.pr_open.make({ number: 34 }),
      Ui.cases.pr_open.make({ number: 34, merged: true }),
      Ui.cases.pr_open.make({ number: 34, merged: true }),
      Ui.cases.settled.make({ ship: "ship" }),
    ]);
  });

  it("reruns a commit found locked on wake before it reconciles", () => {
    const woken = play(ready, [cmd(ship("s1"), "append", edited), on(woke(false), changed)]).state;
    const recommitted = fold(woken, committed("s1"));

    expect(owed(woken)[0]).toBe("commit");
    expect(owed(recommitted)).toEqual(["push", "reconcile"]);
    expect(reconcile(recommitted, "lost")).toEqual([recovered]);
  });

  it("a fork holds the Workspace lock, so writes and execs wait until it ends", () => {
    const forking = play(ready, [cmd(fork("f1"), "append", answered)]).state;

    expect(Phase.guards.ready(forking.phase) && forking.phase.lock).toEqual(
      Lock.cases.fork.make({ fork: "f1" }),
    );
    expect(label(decide(forking, answered, write))).toBe("wait");
    expect(label(decide(forking, answered, exec("z")))).toBe("wait");
    expect(label(decide(forking, changed, ship("s1")))).toBe("refuse:locked");
    expect(label(decide(forking, answered, fork("f2")))).toBe("refuse:locked");
    expect(owed(forking)).toEqual([]);
    expect(fold(forking, forkEnded("f2"))).toEqual(forking);
    expect(fold(forking, forkEnded("f1"))).toEqual(ready);
  });

  it("refuses a fork while the parent runs, is pulled, cloning, failed, locked or deleted", () => {
    const prompted = play(initial, [cmd(createWithPrompt, "append"), on(cloned)]).state;
    const cloning = play(initial, [cmd(create, "append")]).state;

    const failedClone = fold(
      cloning,
      Event.cases.clone_failed.make({ reason: "x", retryable: true }),
    );

    const running = fold(ready, Event.cases.exec_started.make({ exec: "x", command: "npm test" }));

    const deleted = fold(ready, Event.cases.deleted.make({ key: "d1" }));

    expect(label(decide(ready, busy, fork("f1")))).toBe("refuse:busy");
    expect(label(decide(prompted, idle, fork("f1")))).toBe("refuse:busy");
    expect(label(decide(pulledDown, idle, fork("f1")))).toBe("refuse:pulled");
    expect(label(decide(cloning, idle, fork("f1")))).toBe("refuse:not_ready");
    expect(label(decide(failedClone, idle, fork("f1")))).toBe("refuse:not_ready");
    expect(label(decide(initial, idle, fork("f1")))).toBe("refuse:not_ready");
    expect(label(decide(running, idle, fork("f1")))).toBe("refuse:locked");
    expect(label(decide(deleted, idle, fork("f1")))).toBe("refuse:deleted");
    expect(label(decide(ready, changed, fork("f1")))).toBe("append");
  });

  it("a forked session opens ready on the parent's base without owing a clone", () => {
    const state = fold(initial, forked);

    expect(Phase.guards.ready(state.phase) && state.phase.base).toBe("h1");
    expect(Phase.guards.ready(state.phase) && state.phase.branch).toBe("raiden/f1");
    expect(state.keys).toEqual(["fork:f1"]);
    expect(owed(state)).toEqual([]);
    expect(fold(state, forked)).toEqual(state);
    expect(
      fold(state, Event.cases.created.make({ repo: "acme/app", branch: "raiden/f1", key: "a" })),
    ).toEqual(state);
  });

  it("a restart while forking releases the fork lock on reconcile", () => {
    const woken = fold(play(ready, [cmd(fork("f1"), "append")]).state, woke(false));

    expect(owed(woken)).toEqual(["reconcile"]);
    expect(reconcile(woken, "lost")).toEqual([forkEnded("f1"), recovered]);
    expect(reconcile(woken, "lost").reduce(fold, woken)).toEqual(ready);
  });

  it("counts a command's settles until it ends, and starts the next one at zero", () => {
    const started = Event.cases.exec_started.make({ exec: "x", command: "npm test" });
    const settling = Event.cases.exec_settling.make({ exec: "x" });
    const locked = fold(ready, started);
    const twice = [settling, woke(false), settling, woke(false)].reduce(fold, locked);

    expect(Phase.guards.ready(twice.phase) && twice.phase.lock).toEqual(
      Lock.cases.exec.make({ exec: "x", command: "npm test", settles: 2 }),
    );
    expect(owed(twice)).toEqual(["exec_deadline", "reconcile"]);
    expect(reconcile(twice, "lost").reduce(fold, twice)).toEqual(ready);
    expect(fold(reconcile(twice, "lost").reduce(fold, twice), started)).toEqual(locked);
  });

  it("owes a drain until pi takes the first prompt", () => {
    const steps = [cmd(createWithPrompt, "append"), on(cloned), on(drained("m0"))];
    const owing = steps.map((_, index) => owed(play(initial, steps.slice(0, index + 1)).state));

    expect(owing).toEqual([["clone"], ["drain"], []]);
  });
});

describe("out-of-phase events change nothing", () => {
  const locked = fold(ready, Event.cases.exec_started.make({ exec: "x", command: "npm test" }));
  const committing = play(ready, [cmd(ship("s1"), "append", edited)]).state;
  const writing = play(ready, [cmd(ship("s1"), "append", changed)]).state;
  const pulling = play(ready, [cmd(pull("p1"), "append")]).state;
  const pulled = play(ready, pullDown("p1")).state;
  const importing = play(pulled, [cmd(push("u1", "p1", "a"), "append")]).state;
  const pushing = fold(committing, committed("s1"));
  const pullPushing = fold(pulling, committed("p1"));
  const deleted = fold(ready, Event.cases.deleted.make({ key: "d1" }));
  const prompted = play(initial, [cmd(createWithPrompt, "append"), on(cloned)]).state;

  const cases: ReadonlyArray<readonly [string, State, Event]> = [
    [
      "created after create",
      ready,
      Event.cases.created.make({ repo: "a/b", branch: "x", key: "k" }),
    ],
    ["cloned while ready", ready, cloned],
    [
      "clone_failed while ready",
      ready,
      Event.cases.clone_failed.make({ reason: "x", retryable: true }),
    ],
    ["clone_retried while ready", ready, Event.cases.clone_retried.make({ key: "r" })],
    ["asked twice by one call", fold(ready, posed("q1")), posed("q1")],
    ["asked before clone", initial, posed("q1")],
    ["asked while pulled", pulled, posed("q1")],
    ["asked after delete", deleted, posed("q1")],
    ["answered with nothing asked", ready, answeredBy("q1")],
    ["answered for another question", fold(ready, posed("q1")), answeredBy("q2")],
    ["drained for another prompt", prompted, drained("m7")],
    ["drained with no prompt", ready, drained("m0")],
    [
      "exec_started while locked",
      locked,
      Event.cases.exec_started.make({ exec: "y", command: "ls" }),
    ],
    ["exec_ended for another exec", locked, ended("y", "pulled")],
    ["exec_ended with no lock", ready, ended("x", "pulled")],
    ["exec_settling for another exec", locked, Event.cases.exec_settling.make({ exec: "y" })],
    ["exec_settling with no lock", ready, Event.cases.exec_settling.make({ exec: "x" })],
    ["ship_started while locked", locked, Event.cases.ship_started.make({ key: "s" })],
    ["ship_started while writing", writing, Event.cases.ship_started.make({ key: "s3" })],
    ["submitted while pulling", pulling, Event.cases.submitted.make({ operationId: "m1" })],
    [
      "submitted while a pull pushes",
      pullPushing,
      Event.cases.submitted.make({ operationId: "m1" }),
    ],
    [
      "exec_started while writing",
      writing,
      Event.cases.exec_started.make({ exec: "x", command: "ls" }),
    ],
    ["fork_started while writing", writing, Event.cases.fork_started.make({ fork: "f1" })],
    ["ship_committed while writing", writing, committed("s1")],
    ["ship_worded for another ship", writing, worded("s2")],
    ["ship_described for another ship", writing, described("s2")],
    ["ship_worded after the writing ended", committing, worded("s1")],
    ["ship_described after the writing ended", committing, described("s1")],
    ["ship_asked twice", fold(writing, asked("s1", "a")), asked("s1", "b")],
    ["ship_committed for another ship", committing, committed("s2")],
    ["ship_opened before commit", committing, opened("s1")],
    ["ship_opened for a pull", pullPushing, opened("p1")],
    [
      "ship_failed for another ship",
      committing,
      Event.cases.ship_failed.make({ key: "s2", reason: "error" }),
    ],
    ["pulled while locked", locked, pulledAt("p")],
    ["pr_linked while committing", committing, linked("l9")],
    ["pr_linked while pushing", pushing, linked("l9")],
    ["pr_linked before clone", initial, linked("l9")],
    ["pr_linked for the linked PR", fold(ready, linked("l1")), linked("l2")],
    [
      "pr_linked replayed after a relink",
      fold(fold(ready, linked("l1")), linked("l2", 35)),
      linked("l1"),
    ],
    ["pulled while committing the pull", pulling, pulledAt("p1")],
    ["pulled for a PR ship", pushing, pulledAt("s1")],
    ["pulled for another pull", pullPushing, pulledAt("p2")],
    ["pulled while recovering", fold(pullPushing, woke(false)), pulledAt("p1")],
    ["ship_started while pushing", pushing, Event.cases.ship_started.make({ key: "s3" })],
    ["reclaimed while ready", ready, Event.cases.reclaimed.make({ key: "t" })],
    ["reclaimed while importing", importing, Event.cases.reclaimed.make({ key: "t" })],
    [
      "push_started for another pull",
      pulled,
      Event.cases.push_started.make({ key: "u", pull: "p2", hash: "a" }),
    ],
    [
      "push_started while importing",
      importing,
      Event.cases.push_started.make({ key: "u2", pull: "p1", hash: "b" }),
    ],
    ["pushed with no import", pulled, pushed("u1")],
    ["pushed for another import", importing, pushed("u2")],
    [
      "exec_started while pulled",
      pulled,
      Event.cases.exec_started.make({ exec: "x", command: "ls" }),
    ],
    ["recovered while locked", fold(locked, woke(false)), recovered],
    ["recovered while live", ready, recovered],
    ["woke while idle", ready, woke(false)],
    ["cloned before create", initial, cloned],
    ["forked while ready", ready, forked],
    ["forked while cloning", play(initial, [cmd(create, "append")]).state, forked],
    ["fork_started while locked", locked, Event.cases.fork_started.make({ fork: "f1" })],
    ["fork_ended with no lock", ready, forkEnded("f1")],
    ["fork_ended for an exec lock", locked, forkEnded("x")],
    ["fork_started while pulled", pulled, Event.cases.fork_started.make({ fork: "f1" })],
    ["purged before delete", ready, purged],
    ["purged twice", fold(deleted, purged), purged],
    ["deleted twice", deleted, Event.cases.deleted.make({ key: "d2" })],
    ["cloned after delete", deleted, cloned],
    ["woke after delete", deleted, woke(true)],
    [
      "exec_started after delete",
      deleted,
      Event.cases.exec_started.make({ exec: "x", command: "" }),
    ],
  ];

  for (const [name, state, event] of cases) {
    it(name, () => {
      expect(fold(state, event)).toEqual(state);
    });
  }
});

const host: ReadonlyArray<Step> = [
  see(idle),
  see(busy),
  see(answered),
  see(changed),
  see(unconfigured),
  see(blocked),
  cmd(create, ""),
  cmd(createWithPrompt, ""),
  cmd(Command.cases.create.make({ ...create, branch: "dev", key: "c2" }), ""),
  on(cloned),
  on(Event.cases.clone_failed.make({ reason: "x", retryable: true })),
  on(Event.cases.clone_failed.make({ reason: "x", retryable: false })),
  cmd(Command.cases.retry_clone.make({ key: "r1" }), ""),
  cmd(Command.cases.retry_clone.make({ key: "r2" }), ""),
  on(drained("m0")),
  cmd(submit("m1"), ""),
  cmd(submit("m2"), ""),
  cmd(ask("q1"), ""),
  cmd(ask("q2"), ""),
  on(posed("q3")),
  on(answeredBy("q1")),
  on(answeredBy("q3")),
  cmd(rerun("m1"), ""),
  cmd(rerun("m3"), ""),
  on(turnEnded("m0")),
  on(turnEnded("m1")),
  on(turnEnded("m2")),
  cmd(stop, ""),
  cmd(setModel, ""),
  cmd(write, ""),
  cmd(exec("x"), ""),
  cmd(exec("y"), ""),
  cmd(serve, ""),
  cmd(preview, ""),
  cmd(restart, ""),
  on(ended("x", "pulled")),
  on(ended("y", "lost")),
  cmd(ship("s1"), "", changed),
  cmd(ship("s1"), "", edited),
  cmd(ship("s2"), "", changed),
  cmd(ship("s2"), "", unshipped),
  on(asked("s1", "a")),
  on(worded("s1")),
  on(worded("s2")),
  on(described("s1")),
  on(described("s2")),
  on(committed("s1")),
  on(committed("s2")),
  on(opened("s1")),
  on(opened("s2")),
  on(Event.cases.ship_failed.make({ key: "s1", reason: "refused" })),
  on(Event.cases.ship_failed.make({ key: "s2", reason: "interrupted" })),
  cmd(link("l1"), ""),
  on(linked("l7", 36)),
  on(mergedPr("l8")),
  cmd(shipWith("s3"), "", changed),
  cmd(merge, "", answered),
  cmd(prAction, ""),
  cmd(pull("p1"), ""),
  cmd(pull("p2"), ""),
  on(committed("p1")),
  on(committed("p2")),
  on(pulledAt("p1")),
  on(pulledAt("p2")),
  on(Event.cases.ship_failed.make({ key: "p1", reason: "rejected" })),
  cmd(reclaim("t1"), ""),
  cmd(reclaim("t2"), ""),
  cmd(push("u1", "p1", "a"), ""),
  cmd(push("u2", "p1", "b"), ""),
  cmd(push("u3", "p2", "a"), ""),
  on(pushed("u1")),
  on(pushed("u3")),
  on(woke(true)),
  on(woke(false)),
  on(recovered),
  cmd(fork("f1"), ""),
  cmd(fork("f2"), ""),
  on(forkEnded("f1")),
  on(forkEnded("f2")),
  on(forked),
  cmd(remove("d1"), ""),
  on(purged),
  see(idle),
  see(answered),
  see(changed),
  see(busy),
  see(idle),
  see(answered),
];

const pick = Arbitrary.map(
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: host.length - 1 }))),
  (index) => host[index] ?? see(idle),
);

const reached = new Set<string>();

const askedIn = (state: State) => (state.asking === undefined ? [] : [`${state.phase._tag}/asked`]);

const placements = (state: State) => [...askedIn(state), ...phasesOf(state)];

const phasesOf = (state: State) =>
  Phase.match(state.phase, {
    new: () => ["new"],
    cloning: (cloning) => ["cloning", ...(cloning.prompt === undefined ? [] : ["cloning/prompt"])],
    clone_failed: () => ["clone_failed"],
    pulled: (pulled) => ["pulled", ...(pulled.importing === undefined ? [] : ["pulled/importing"])],
    deleted: (deleted) => [deleted.purged ? "deleted/purged" : "deleted"],
    ready: (phase) => [
      `ready/${phase.lock._tag}/${phase.ship._tag}/${phase.recovering ? "recovering" : "live"}`,
      ...(phase.prompt === undefined ? [] : ["ready/prompt"]),
      ...(phase.turns.length === 0 ? [] : ["ready/turn"]),
      ...(phase.turns.length > 1 ? ["ready/turns"] : []),
      ...(Lock.guards.commit(phase.lock) && phase.lock.machine !== undefined
        ? ["ready/commit/pull"]
        : []),
      ...(Ship.guards.pushing(phase.ship) && phase.ship.machine !== undefined
        ? ["ready/pushing/pull"]
        : []),
    ],
  });

const settled = (state: State) =>
  Phase.match(state.phase, {
    new: () => true,
    cloning: () => false,
    clone_failed: () => true,
    pulled: (pulled) => pulled.importing === undefined,
    deleted: (deleted) => deleted.purged,
    ready: (phase) =>
      phase.prompt === undefined &&
      !phase.recovering &&
      !Lock.guards.exec(phase.lock) &&
      !Lock.guards.commit(phase.lock) &&
      !Ship.guards.writing(phase.ship) &&
      !Ship.guards.pushing(phase.ship),
  });

const everyCommand: ReadonlyArray<Command> = [
  create,
  Command.cases.retry_clone.make({ key: "r9" }),
  submit("m9"),
  ask("q9"),
  stop,
  setModel,
  write,
  exec("z"),
  serve,
  preview,
  restart,
  ship("s9"),
  shipWith("s8"),
  merge,
  pull("p9"),
  reclaim("t9"),
  push("u9", "p9", "z"),
  fork("f9"),
];

const blockedPull = (ready: Phase) =>
  Phase.guards.ready(ready) && (ready.prompt !== undefined || ready.turns.length > 0)
    ? "refuse:busy"
    : "refuse:locked";

const answers = (step: Step, call: string) =>
  "event" in step && Event.guards.answered(step.event) && step.event.call === call;

const asks = (step: Step) =>
  ("event" in step && Event.guards.asked(step.event)) ||
  ("command" in step && Command.guards.ask(step.command));

const stays = (before: State, step: Step, after: State) => {
  if (before.asking !== undefined && !answers(step, before.asking.call) && !asks(step)) {
    expect(after.asking).toEqual(before.asking);
  }
};

const check = (state: State, observed: Observed) => {
  expect(invariants(state)).toEqual([]);
  view(state, observed);
  expect(owed(state).length === 0).toBe(settled(state));

  for (const outcome of ["pulled", "lost"] as const) {
    const woken = fold(state, woke(true));
    const after = reconcile(woken, outcome).reduce(fold, woken);

    expect(invariants(after)).toEqual([]);

    if (Phase.guards.ready(after.phase)) {
      expect(after.phase.recovering).toBe(false);
      expect(after.phase.lock).toEqual(Lock.cases.free.make({}));
    }
  }

  if (Phase.guards.ready(state.phase) && !Lock.guards.free(state.phase.lock)) {
    expect(label(decide(state, observed, write))).toBe("wait");
    expect(label(decide(state, observed, exec("z")))).toBe("wait");
    expect(label(decide(state, idle, pull("p9")))).toBe(blockedPull(state.phase));
    expect(label(decide(state, idle, fork("f9")))).toBe(blockedPull(state.phase));
  }

  if (Phase.guards.ready(state.phase) && Lock.guards.exec(state.phase.lock)) {
    expect(label(decide(state, observed, serve))).toBe("wait");
    expect(label(decide(state, observed, preview))).toBe("wait");
    expect(label(decide(state, observed, restart))).toBe("refuse:locked");
  }

  if (
    Phase.guards.ready(state.phase) &&
    (Lock.guards.commit(state.phase.lock) ||
      Ship.guards.writing(state.phase.ship) ||
      Ship.guards.pushing(state.phase.ship))
  ) {
    expect(label(decide(state, observed, submit("m9")))).toBe(
      (Lock.guards.commit(state.phase.lock) && state.phase.lock.machine !== undefined) ||
        (Ship.guards.pushing(state.phase.ship) && state.phase.ship.machine !== undefined)
        ? "refuse:locked"
        : "append",
    );
    expect(label(decide(state, idle, pull("p9")))).toBe(blockedPull(state.phase));
  }

  if (Phase.guards.ready(state.phase) && Ship.guards.writing(state.phase.ship)) {
    expect(label(decide(state, observed, write))).toBe("refuse:locked");
    expect(label(decide(state, observed, exec("z")))).toBe("refuse:locked");
    expect(label(decide(state, idle, fork("f9")))).toBe(blockedPull(state.phase));
  }

  if (Phase.guards.ready(state.phase) && state.phase.prompt !== undefined) {
    expect(label(decide(state, idle, pull("p9")))).toBe("refuse:busy");
  }

  if (Phase.guards.ready(state.phase) && state.phase.turns.length > 0) {
    expect(label(decide(state, { ...idle, changes: true }, ship("s9")))).toBe("refuse:busy");
    expect(label(decide(state, idle, pull("p9")))).toMatch(/^refuse:(busy|locked)$/u);
  }

  const offered = view(state, observed);

  if (state.asking === undefined) {
    expect(offered._tag).not.toBe("waiting");
  } else {
    expect(["ready", "settled", "pr_open"]).not.toContain(offered._tag);
  }

  expect("ship" in offered && offered.ship !== undefined).toBe(
    label(decide(state, observed, ship("s9"))) === "append",
  );

  if (!observed.changes && !observed.ahead) {
    expect(label(decide(state, observed, ship("s9")))).not.toBe("append");
  }

  if (Phase.guards.pulled(state.phase)) {
    expect(label(decide(state, observed, submit("m9")))).toBe("refuse:pulled");
    expect(label(decide(state, observed, write))).toBe("refuse:pulled");
    expect(label(decide(state, observed, fork("f9")))).toBe("refuse:pulled");
    expect(view(state, observed)._tag).toBe("pulled");
  }

  if (Phase.guards.pulled(state.phase) && state.phase.importing !== undefined) {
    expect(label(decide(state, observed, reclaim("t9")))).toBe("refuse:locked");
  }

  if (Phase.guards.deleted(state.phase)) {
    for (const command of everyCommand) {
      expect(label(decide(state, observed, command))).toBe("refuse:deleted");
    }
  }
};

it.prop(
  "any host sequence keeps invariants, the Workspace lock, one writer and an owed job",
  [Arbitrary.array(pick, { minLength: 30, maxLength: 80 })],
  ([steps]) => {
    for (const start of [initial, ready, pulledDown, pulledFrom(fold(ready, posed("q1")))]) {
      let state = start;

      for (const step of steps) {
        const before = state;
        const result = apply(state, step);
        state = result.state;

        for (const name of placements(state)) {
          reached.add(name);
        }

        check(state, step.observed);
        stays(before, step, state);

        if (result.decision === "append") {
          expect(state).not.toEqual(before);
        }

        if ("command" in step && result.decision === "append") {
          expect(label(decide(state, step.observed, step.command))).not.toBe("append");
        }

        if (result.decision === "duplicate" || result.decision?.startsWith("refuse") === true) {
          expect(state).toEqual(before);
        }
      }
    }
  },
  { arbitrary: { runs: 1000 }, timeout: 30_000 },
);

it("the generated sequences reach every phase, lock, ship and pull placement", () => {
  for (const reachedName of [
    "new",
    "cloning",
    "cloning/prompt",
    "clone_failed",
    "pulled",
    "pulled/importing",
    "deleted",
    "deleted/purged",
    "ready/prompt",
    "ready/turn",
    "ready/turns",
    "ready/free/idle/live",
    "ready/exec/idle/live",
    "ready/fork/idle/live",
    "ready/fork/idle/recovering",
    "ready/commit/idle/live",
    "ready/free/writing/live",
    "ready/free/writing/recovering",
    "ready/free/pushing/live",
    "ready/free/failed/live",
    "ready/exec/idle/recovering",
    "ready/commit/idle/recovering",
    "ready/free/pushing/recovering",
    "ready/commit/pull",
    "ready/pushing/pull",
    "ready/asked",
    "pulled/asked",
  ]) {
    expect(reached, reachedName).toContain(reachedName);
  }
});

const uiPool: ReadonlyArray<Ui> = [
  Ui.cases.ready.make({}),
  Ui.cases.running_turn.make({}),
  Ui.cases.running_command.make({ command: "npm test" }),
  Ui.cases.running_command.make({ command: "pnpm build" }),
  Ui.cases.pr_open.make({ number: 12 }),
  Ui.cases.settled.make({}),
  Ui.cases.waiting.make({ question: "Which colour?" }),
  waiting,
];

const pickUi = Arbitrary.map(
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: uiPool.length - 1 }))),
  (index) => uiPool[index] ?? Ui.cases.ready.make({}),
);

const anyIndex = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })));

it.prop(
  "the index row follows every view change and converges under reordered, repeated delivery",
  [
    Arbitrary.array(pickUi, { minLength: 1, maxLength: 30 }),
    Arbitrary.array(anyIndex, { maxLength: 40 }),
    anyIndex,
  ],
  ([uis, deliveries, at]) => {
    const sent: Array<Published> = [];
    let last: Published | undefined;

    for (const ui of uis) {
      const next = publish(last, ui);

      expect(next.rev).toBeGreaterThanOrEqual(last?.rev ?? 0);
      expect(next.rev > (last?.rev ?? 0)).toBe(
        last === undefined || JSON.stringify(last.ui) !== JSON.stringify(ui),
      );
      expect(next.ui).toEqual(ui);
      sent.push(next);
      last = next;
    }

    const final = sent.at(-1);
    const order = deliveries.map((index) => sent[index % sent.length]);
    order.splice(at % (order.length + 1), 0, final);

    let row: Published | undefined;

    for (const incoming of order) {
      if (incoming !== undefined) {
        row = keep(row, incoming);
      }
    }

    expect(row).toEqual(final);
  },
  { arbitrary: { runs: 500 } },
);
