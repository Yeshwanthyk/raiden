import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Schema } from "effect";
import { decide, fold, invariants, view } from "./fold.ts";
import type { Observed, State } from "./state.ts";
import { Command, Decision, Event, Lock, Phase, Ship, initial } from "./state.ts";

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

const idle = { busy: false, answered: false, dirty: false } satisfies Observed;
const busy = { ...idle, busy: true } satisfies Observed;
const answered = { ...idle, answered: true } satisfies Observed;
const changed = { ...answered, dirty: true } satisfies Observed;
const unconfigured = { ...idle, failure: "Provider is not configured: chatgpt" } satisfies Observed;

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

  for (const step of steps) {
    const result = apply(current, step);

    if ("command" in step) {
      expect(result.decision, `${step.command._tag}`).toBe(step.expect);
    }

    current = result.state;
    expect(invariants(current)).toEqual([]);
    path.push(view(current, step.observed)._tag);
  }

  return { state: current, path };
};

const cmd = (command: Command, expected: string, observed: Observed = idle) =>
  ({ observed, command, expect: expected }) satisfies Step;

const on = (event: Event, observed: Observed = idle) => ({ observed, event }) satisfies Step;

const see = (observed: Observed) => ({ observed }) satisfies Step;

const create = Command.cases.create.make({ repo: "acme/app", branch: "main", key: "c1" });
const cloned = Event.cases.cloned.make({ head: "h1" });
const submit = (key: string) => Command.cases.submit.make({ key });
const write = Command.cases.write.make({});
const exec = (id: string) => Command.cases.exec.make({ exec: id });

const ended = (id: string, outcome: "pulled" | "lost") =>
  Event.cases.exec_ended.make({ exec: id, outcome });

const ship = (key: string) => Command.cases.ship.make({ key });
const committed = (key: string) => Event.cases.ship_committed.make({ key, head: "h2" });
const pr = { number: 12, url: "https://github.com/acme/app/pull/12", head: "h2" };
const opened = (key: string) => Event.cases.ship_opened.make({ key, pr });
const pull = (key: string) => Command.cases.pull.make({ key });
const woke = (running: boolean) => Event.cases.woke.make({ busy: running });
const recovered = Event.cases.recovered.make({});

const ready = fold(apply(initial, cmd(create, "append")).state, cloned);

const rows: ReadonlyArray<Row> = [
  {
    name: "create and clone",
    protects: "binding is written once",
    steps: [cmd(create, "append"), on(cloned)],
    path: ["cloning", "ready"],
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
      cmd(submit("phone"), "go"),
      see(busy),
      cmd(submit("laptop"), "go", busy),
      see(answered),
    ],
    path: ["cloning", "ready", "ready", "running_turn", "running_turn", "settled"],
  },
  {
    name: "retry after a dropped socket",
    protects: "I3: same operationId reaches pi, which answers accepted: false",
    steps: [cmd(submit("m1"), "go"), see(busy), cmd(submit("m1"), "go", busy), see(answered)],
    path: ["ready", "running_turn", "running_turn", "settled"],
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
      cmd(submit("m1"), "go", unconfigured),
      see(busy),
      see(answered),
    ],
    path: ["running_turn", "error", "error", "running_turn", "settled"],
  },
  {
    name: "ship opens a PR",
    protects: "I5: commit holds the lock, push goes to raiden/<session>",
    steps: [
      cmd(ship("s1"), "append", changed),
      cmd(write, "wait", changed),
      on(committed("s1"), changed),
      on(opened("s1")),
      cmd(ship("s1"), "duplicate"),
      see(changed),
    ],
    path: ["shipping", "shipping", "shipping", "pr_open", "pr_open", "settled"],
  },
  {
    name: "push rejected by the proxy",
    protects: "I5: failure is recorded, a new ship may start",
    steps: [
      cmd(ship("s1"), "append", changed),
      on(committed("s1"), changed),
      on(Event.cases.ship_failed.make({ key: "s1", reason: "refused" }), changed),
      cmd(ship("s2"), "append", changed),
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
    name: "turn starts while ship pushes",
    protects: "the push holds no Workspace lock",
    steps: [
      cmd(ship("s1"), "append", changed),
      on(committed("s1"), changed),
      cmd(submit("m2"), "go", changed),
      cmd(write, "go", busy),
      on(opened("s1"), busy),
      see(changed),
    ],
    path: ["shipping", "shipping", "shipping", "running_turn", "running_turn", "settled"],
  },
  {
    name: "pull while a turn runs",
    protects: "I6: one writer",
    steps: [cmd(pull("p1"), "refuse:busy", busy)],
    path: ["running_turn"],
  },
  {
    name: "pull twice",
    protects: "I6: one pull holds the session",
    steps: [
      cmd(pull("p1"), "append", answered),
      cmd(pull("p1"), "duplicate"),
      cmd(pull("p2"), "refuse:already_pulled"),
      cmd(submit("m1"), "refuse:pulled"),
      cmd(write, "refuse:pulled"),
    ],
    path: ["pulled", "pulled", "pulled", "pulled", "pulled"],
  },
  {
    name: "push after the web took the session back and ran a turn",
    protects: "I6: a stale push never lands",
    steps: [
      cmd(pull("p1"), "append"),
      cmd(Command.cases.reclaim.make({ key: "t1" }), "append"),
      cmd(submit("m3"), "go"),
      see(answered),
      cmd(Command.cases.push.make({ key: "u1", pull: "p1", head: "h9" }), "refuse:stale", answered),
    ],
    path: ["pulled", "ready", "ready", "settled", "settled"],
  },
  {
    name: "push matching the pull",
    protects: "I6: the session returns with the pushed head",
    steps: [
      cmd(pull("p1"), "append"),
      cmd(Command.cases.push.make({ key: "u1", pull: "p1", head: "h9" }), "append"),
      cmd(Command.cases.push.make({ key: "u1", pull: "p1", head: "h9" }), "duplicate"),
    ],
    path: ["pulled", "ready", "ready"],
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
      cmd(ship("s1"), "append", changed),
      cmd(exec("x"), "wait", changed),
      on(committed("s1"), changed),
      cmd(exec("x"), "append", busy),
    ],
    path: ["shipping", "shipping", "shipping", "running_command"],
  },
  {
    name: "redeploy during the ship commit",
    protects: "I2: an interrupted commit frees the lock as a ship failure",
    steps: [
      cmd(ship("s1"), "append", changed),
      on(woke(false), changed),
      on(Event.cases.ship_failed.make({ key: "s1", reason: "interrupted" }), changed),
      on(recovered, changed),
    ],
    path: ["shipping", "resuming", "resuming", "error"],
  },
  {
    name: "redeploy during the clone",
    protects: "a cut clone is a retryable failure",
    steps: [
      cmd(create, "append"),
      on(woke(false)),
      cmd(Command.cases.retry_clone.make({ key: "r1" }), "append"),
    ],
    path: ["cloning", "error", "cloning"],
  },
  {
    name: "pull while ship pushes",
    protects: "I6: the cloud finishes its ship first",
    steps: [
      cmd(ship("s1"), "append", changed),
      on(committed("s1")),
      cmd(pull("p1"), "refuse:locked"),
    ],
    path: ["shipping", "shipping", "shipping"],
  },
];

const fresh = new Set([
  "create and clone",
  "clone fails, retry clones",
  "create again: same binding is a duplicate, another is a conflict",
  "phone and laptop submit together",
  "submit while cloning",
  "redeploy during the clone",
]);

describe("session scenarios", () => {
  for (const row of rows) {
    it(`${row.name} (${row.protects})`, () => {
      expect(play(fresh.has(row.name) ? initial : ready, row.steps).path).toEqual(row.path);
    });
  }

  it("records the pushed head", () => {
    const { state } = play(ready, [
      cmd(pull("p1"), "append"),
      cmd(Command.cases.push.make({ key: "u1", pull: "p1", head: "h9" }), "append"),
    ]);

    expect(Phase.guards.ready(state.phase) && state.phase.head).toBe("h9");
  });
});

describe("out-of-phase events change nothing", () => {
  const locked = fold(ready, Event.cases.exec_started.make({ exec: "x" }));
  const committing = play(ready, [cmd(ship("s1"), "append", changed)]).state;
  const pulled = play(ready, [cmd(pull("p1"), "append")]).state;
  const pushing = fold(committing, committed("s1"));
  const waking = fold(ready, woke(true));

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
    ["exec_started while locked", locked, Event.cases.exec_started.make({ exec: "y" })],
    ["exec_ended for another exec", locked, ended("y", "pulled")],
    ["exec_ended with no lock", ready, ended("x", "pulled")],
    ["ship_started while locked", locked, Event.cases.ship_started.make({ key: "s" })],
    ["ship_committed for another ship", committing, committed("s2")],
    ["ship_opened before commit", committing, opened("s1")],
    [
      "ship_failed for another ship",
      committing,
      Event.cases.ship_failed.make({ key: "s2", reason: "error" }),
    ],
    ["pulled while locked", locked, Event.cases.pulled.make({ key: "p" })],
    ["pulled while committing", committing, Event.cases.pulled.make({ key: "p" })],
    ["pulled while pushing", pushing, Event.cases.pulled.make({ key: "p" })],
    ["pulled while recovering", waking, Event.cases.pulled.make({ key: "p" })],
    ["ship_started while pushing", pushing, Event.cases.ship_started.make({ key: "s3" })],
    ["reclaimed while ready", ready, Event.cases.reclaimed.make({ key: "t" })],
    [
      "pushed for another pull",
      pulled,
      Event.cases.pushed.make({ key: "u", pull: "p2", head: "h" }),
    ],
    ["exec_started while pulled", pulled, Event.cases.exec_started.make({ exec: "x" })],
    ["recovered while locked", fold(locked, woke(false)), recovered],
    ["cloned before create", initial, cloned],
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
  see(unconfigured),
  cmd(create, ""),
  cmd(Command.cases.create.make({ ...create, branch: "dev", key: "c2" }), ""),
  on(cloned),
  on(Event.cases.clone_failed.make({ reason: "x", retryable: true })),
  on(Event.cases.clone_failed.make({ reason: "x", retryable: false })),
  cmd(Command.cases.retry_clone.make({ key: "r1" }), ""),
  cmd(Command.cases.retry_clone.make({ key: "r2" }), ""),
  cmd(submit("m1"), ""),
  cmd(write, ""),
  cmd(exec("x"), ""),
  cmd(exec("y"), ""),
  on(ended("x", "pulled")),
  on(ended("y", "lost")),
  cmd(ship("s1"), ""),
  cmd(ship("s2"), ""),
  on(committed("s1")),
  on(committed("s2")),
  on(opened("s1")),
  on(opened("s2")),
  on(Event.cases.ship_failed.make({ key: "s1", reason: "refused" })),
  on(Event.cases.ship_failed.make({ key: "s2", reason: "interrupted" })),
  cmd(pull("p1"), ""),
  cmd(pull("p2"), ""),
  cmd(Command.cases.reclaim.make({ key: "t1" }), ""),
  cmd(Command.cases.reclaim.make({ key: "t2" }), ""),
  cmd(Command.cases.push.make({ key: "u1", pull: "p1", head: "h3" }), ""),
  cmd(Command.cases.push.make({ key: "u2", pull: "p2", head: "h4" }), ""),
  on(woke(true)),
  on(woke(false)),
  on(recovered),
];

const pick = Arbitrary.map(
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: host.length - 1 }))),
  (index) => host[index] ?? see(idle),
);

const reached = new Set<string>();

const placement = (state: State) =>
  Phase.match(state.phase, {
    new: () => "new",
    cloning: () => "cloning",
    clone_failed: () => "clone_failed",
    pulled: () => "pulled",
    ready: (phase) =>
      `ready/${phase.lock._tag}/${phase.ship._tag}/${phase.recovering ? "recovering" : "live"}`,
  });

const check = (state: State, observed: Observed) => {
  expect(invariants(state)).toEqual([]);
  view(state, observed);

  if (Phase.guards.ready(state.phase) && !Lock.guards.free(state.phase.lock)) {
    expect(label(decide(state, observed, write))).toBe("wait");
    expect(label(decide(state, observed, exec("z")))).toBe("wait");
    expect(label(decide(state, idle, pull("p9")))).toBe("refuse:locked");
  }

  if (Phase.guards.ready(state.phase) && Ship.guards.pushing(state.phase.ship)) {
    expect(label(decide(state, idle, pull("p9")))).toBe("refuse:locked");
  }

  if (Phase.guards.pulled(state.phase)) {
    expect(label(decide(state, observed, submit("m9")))).toBe("refuse:pulled");
    expect(label(decide(state, observed, write))).toBe("refuse:pulled");
    expect(view(state, observed)._tag).toBe("pulled");
  }
};

it.prop(
  "any host sequence keeps invariants, the Workspace lock and one writer",
  [Arbitrary.array(pick, { minLength: 1, maxLength: 60 })],
  ([steps]) => {
    for (const start of [initial, ready]) {
      let state = start;

      for (const step of steps) {
        const before = state;
        const result = apply(state, step);
        state = result.state;
        reached.add(placement(state));
        check(state, step.observed);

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
  { arbitrary: { runs: 2000 } },
);

it("the generated sequences reach every lock and ship placement", () => {
  for (const reachedName of [
    "new",
    "cloning",
    "clone_failed",
    "pulled",
    "ready/free/idle/live",
    "ready/exec/idle/live",
    "ready/commit/idle/live",
    "ready/free/pushing/live",
    "ready/free/failed/live",
    "ready/exec/idle/recovering",
    "ready/commit/idle/recovering",
  ]) {
    expect(reached, reachedName).toContain(reachedName);
  }
});
