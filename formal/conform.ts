import { decide, fold, held, reconcile } from "../src/session/fold.ts";
import type { ExecOutcome, Observed, State } from "../src/session/state.ts";
import { Command, Decision, Event, initial } from "../src/session/state.ts";
import type { Initial, State as Modeled, Step } from "../src/session/sync.types.ts";

type Box = Omit<Modeled, "lock">;

type Outcome = typeof ExecOutcome.Type;

const quiet = { busy: false, answered: true, changes: true, ahead: false } satisfies Observed;

const ready = [
  Event.cases.created.make({ repo: "Yeshwanthyk/raiden-fixture", branch: "main", key: "create" }),
  Event.cases.cloned.make({ head: "base", defaultBranch: "main" }),
].reduce(fold, initial);

const lockOf = (state: State) => {
  const lock = held(state);

  if (lock === undefined) {
    throw new Error("the session left ready");
  }

  switch (lock) {
    case "free":
    case "exec":
    case "commit":
      return lock;
    default:
      return lock satisfies never;
  }
};

let session = ready;

let box: Box = {
  tool: "idle",
  box: "clean",
  proc: "none",
  stale: false,
  lost: false,
};

let calls = 0;

const lines: Array<Step | Initial> = [{ state: { lock: lockOf(session), ...box } }];

const log = (action: Step["action"]) => {
  lines.push({ action, state: { lock: lockOf(session), ...box } } satisfies Step);
};

const asks = (command: Command) => decide(session, quiet, command);

const apply = (events: ReadonlyArray<Event>) => {
  session = events.reduce(fold, session);
};

const pull = (ok: boolean) => {
  if (ok) {
    box = { ...box, lost: box.lost || (box.box === "dirty" && box.stale), box: "clean" };
  }

  const outcome: Outcome = ok ? "pulled" : "lost";

  return outcome;
};

const finalize = (ok: boolean) => {
  const outcome = pull(ok);

  box = { ...box, proc: "none", box: outcome === "lost" ? "clean" : box.box, tool: "idle" };

  return outcome;
};

const exec = () => `call-${calls}`;

const steps = {
  write: () => {
    if (Decision.guards.go(asks(Command.cases.write.make({})))) {
      box = { ...box, stale: box.box === "dirty" };
      log("Write");
    }
  },
  take: () => {
    calls += 1;

    const decision = asks(Command.cases.exec.make({ exec: exec(), command: "npm test" }));

    if (Decision.guards.append(decision)) {
      apply(decision.events);
      box = { ...box, tool: "taken" };
      log("Take");
    }
  },
  spawn: () => {
    box = { ...box, tool: "running", proc: "live", stale: false };
    log("Spawn");
  },
  change: () => {
    box = { ...box, box: "dirty" };
    log("Change");
  },
  exit: (ok: boolean) => {
    pull(ok);
    box = { ...box, tool: "ended", proc: "none" };
    log("Exit");
  },
  fail: () => {
    box = { ...box, tool: "failed" };
    log("Fail");
  },
  release: (ok: boolean, action: "Release" | "Recover") => {
    apply([Event.cases.exec_ended.make({ exec: exec(), outcome: finalize(ok) })]);
    log(action);
  },
  restart: () => {
    apply([Event.cases.woke.make({ busy: true })]);
    box = { ...box, tool: "cut" };
    log("Restart");
  },
  reconcile: (ok: boolean) => {
    const outcome = finalize(ok);

    box = { ...box, box: "clean" };
    apply(reconcile(session, outcome));
    log("Reconcile");
  },
  push: () => {
    if (Decision.guards.go(asks(Command.cases.serve.make({ command: "npx vite" })))) {
      box = { ...box, stale: false };
      log("Push");
    }
  },
  ship: () => {
    const decision = asks(Command.cases.ship.make({ key: "ship" }));

    if (Decision.guards.append(decision)) {
      apply(decision.events);
      log("Ship");
    }
  },
  committed: () => {
    apply([Event.cases.ship_committed.make({ key: "ship", head: "shipped" })]);
    log("Committed");
  },
};

const story = [
  steps.write,
  steps.take,
  steps.write,
  steps.spawn,
  steps.change,
  () => steps.exit(true),
  () => steps.release(true, "Release"),
  steps.write,
  steps.take,
  steps.spawn,
  steps.change,
  () => steps.exit(false),
  steps.write,
  () => steps.release(false, "Release"),
  steps.write,
  steps.take,
  steps.fail,
  () => steps.release(true, "Recover"),
  steps.take,
  steps.spawn,
  steps.change,
  steps.restart,
  steps.write,
  () => steps.reconcile(true),
  steps.push,
  steps.ship,
  steps.write,
  steps.committed,
  steps.write,
];

const replays = new Map([
  ["story", story],
  ["lost", [steps.take, steps.spawn, steps.change, steps.write, () => steps.exit(true)]],
]);

for (const step of replays.get(process.argv[2] ?? "story") ?? []) {
  step();
}

process.stdout.write(
  lines
    .map((line) => JSON.stringify(line))
    .join("\n")
    .concat("\n"),
);
