import { Option } from "effect";
import type { Box, ExecHost, Runner, RunEvent } from "../src/session/exec.ts";
import { DEADLINE, GRACE, createExecTools, serial } from "../src/session/exec.ts";
import { decide, fold, held, reconcile } from "../src/session/fold.ts";
import type { ExecOutcome, Observed, State } from "../src/session/state.ts";
import { Command, Decision, Event, initial } from "../src/session/state.ts";
import type { Initial, State as Modeled, Step } from "../src/session/sync.types.ts";

type World = Omit<Modeled, "lock">;

type Outcome = typeof ExecOutcome.Type;

type Next = IteratorResult<RunEvent, undefined>;

const SETTLE = 200;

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

  return lock;
};

const channel = () => {
  const queue: Array<Next | Error> = [];

  const waiting: Array<PromiseWithResolvers<Next>> = [];

  const deliver = () => {
    while (queue.length > 0 && waiting.length > 0) {
      const item = queue.shift();

      const next = waiting.shift();

      if (item === undefined || next === undefined) {
        return;
      }

      if (item instanceof Error) {
        next.reject(item);
      } else {
        next.resolve(item);
      }
    }
  };

  const iterable: AsyncIterable<RunEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        const next = Promise.withResolvers<Next>();

        waiting.push(next);
        deliver();

        return next.promise;
      },
    }),
  };

  return {
    events: () => iterable,
    exit: (code: number) => {
      queue.push({ done: false, value: { name: "exit", code } }, { done: true, value: undefined });
      deliver();
    },
    fail: (error: Error) => {
      queue.push(error);
      deliver();
    },
  };
};

let session = ready;

let world: World = {
  tool: "idle",
  box: "clean",
  proc: "none",
  stale: false,
  lost: false,
  push: "none",
  pull: "none",
  stuck: false,
  under: false,
};

let mode: "Settle" | "Expired" | "Reconcile" = "Settle";

let stream = channel();

let pulling = Option.none<{
  readonly done: PromiseWithResolvers<number>;
  readonly signal: AbortSignal;
}>();

let pushing = Option.none<PromiseWithResolvers<number>>();

let calls = 0;

const lines: Array<Step | Initial> = [{ state: { lock: lockOf(session), ...world } }];

const log = (action: Step["action"]) => {
  lines.push({ action, state: { lock: lockOf(session), ...world } } satisfies Step);
};

const asks = (command: Command) => decide(session, quiet, command);

const apply = (events: ReadonlyArray<Event>) => {
  session = events.reduce(fold, session);
};

const ended = (outcome: Outcome) => {
  world = { ...world, tool: world.stuck ? "orphan" : "idle", stuck: false };
  log(outcome === "pulled" ? "Release" : "Lose");
};

const box: Box = {
  exec: async (_command, options) => {
    if (options.base !== undefined) {
      const server = channel();

      return { id: "server", events: server.events, kill: async () => server.exit(143) };
    }

    world = { ...world, tool: "running", proc: "live", stale: false };
    log("Spawn");
    stream = channel();

    return { id: options.id ?? "exec", events: stream.events, kill: async () => undefined };
  },
  kill: async () => {
    world = { ...world, proc: "none" };
  },
  push: async () => {
    world = { ...world, push: "checked" };
    log("Check");

    const done = Promise.withResolvers<number>();

    pushing = Option.some(done);

    return done.promise;
  },
  pull: async (signal) => {
    world = {
      ...world,
      proc: "none",
      pull: world.box,
      tool: "settling",
      stuck: mode === "Expired",
    };
    log(mode);

    const done = Promise.withResolvers<number>();

    pulling = Option.some({ done, signal });

    return done.promise;
  },
  destroy: async () => {
    world = { ...world, box: "clean" };
  },
  fetchPort: async () => new Response("ok"),
};

const shell: Runner = async () => {
  const done = channel();

  done.exit(0);

  return { id: "shell", events: done.events, kill: async () => undefined };
};

const chain = serial();

const host: ExecHost = {
  session: "conform",
  writable: () => Decision.guards.go(asks(Command.cases.write.make({}))),
  take: async (exec, command) =>
    chain(async () => {
      const decision = asks(Command.cases.exec.make({ exec, command }));

      if (!Decision.guards.append(decision)) {
        return false;
      }

      apply(decision.events);
      world = { ...world, tool: "taken" };
      log("Take");

      return true;
    }),
  release: (exec, outcome) => {
    const next = fold(session, Event.cases.exec_ended.make({ exec, outcome }));

    if (next !== session) {
      session = next;
      ended(outcome);
    }
  },
  serve: async (start) =>
    chain(async () =>
      Decision.guards.go(asks(Command.cases.serve.make({ command: "" })))
        ? Option.some(await start())
        : Option.none(),
    ),
};

const make = () => {
  const made = createExecTools(host, {
    shell: { description: "Shell.", exec: shell },
    container: Option.some({ description: "Container.", box, settle: SETTLE }),
  });

  if (Option.isNone(made.container)) {
    throw new Error("no container tools");
  }

  return { shell: made.shell, sandbox: made.container.value };
};

let tools = make();

const output = { output: () => undefined };

const flush = async () => {
  for (const _ of Array.from({ length: 20 })) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
};

const exec = () => `call-${calls}`;

let running = Promise.resolve<unknown>(undefined);

const steps = {
  write: async () => {
    const result = await tools.shell({ command: "echo note > note" }, output, undefined);

    if (result.isError !== true) {
      world = { ...world, stale: world.box === "dirty" || world.pull === "dirty" };
      log("Write");
    }
  },
  take: async () => {
    calls += 1;
    running = tools.sandbox.run({ command: "npm test" }, exec(), output, undefined);
    await flush();
  },
  change: async () => {
    world = { ...world, box: "dirty" };
    log("Change");
  },
  exit: async (post: boolean) => {
    if (post) {
      world = {
        ...world,
        lost: world.lost || (world.box === "dirty" && world.stale),
        box: "clean",
      };
    }

    world = { ...world, tool: "ended", proc: "none" };
    log("Exit");
    stream.exit(0);
    await flush();
  },
  fail: async () => {
    world = { ...world, tool: "failed" };
    log("Fail");
    stream.fail(new Error("transport"));
    await flush();
  },
  land: async () => {
    world = {
      ...world,
      lost: world.lost || (world.pull === "dirty" && world.stale),
      box: "clean",
      pull: "none",
    };
    log("Land");
    Option.map(pulling, ({ done }) => done.resolve(1));
    pulling = Option.none();
    await flush();
  },
  drop: async () => {
    world = { ...world, pull: "none" };
    log("Drop");
    Option.map(pulling, ({ done }) => done.reject(new Error("ESYNC")));
    pulling = Option.none();
    await flush();
  },
  late: async () => {
    await Option.match(pulling, {
      onNone: async () => undefined,
      onSome: async ({ signal }) =>
        new Promise((resolve) => {
          const alive = setInterval(() => undefined, SETTLE);

          signal.addEventListener(
            "abort",
            () => {
              clearInterval(alive);
              resolve(undefined);
            },
            { once: true },
          );
        }),
    });
    await flush();
  },
  deadline: async (after: number) => {
    const proc = world.proc;

    const due = await tools.sandbox.deadline(exec(), Date.now() + after);

    if (proc === "live" && world.proc === "none") {
      log("Kill");
    }

    return due;
  },
  expire: async (action: "Expired" | "Reconcile") => {
    mode = action;

    const outcome = tools.sandbox.expire(exec());

    await flush();
    mode = "Settle";

    return { outcome };
  },
  stuck: async () => {
    stream.exit(143);
    await running;

    if (world.tool === "orphan") {
      world = { ...world, tool: "idle" };
      log("Orphaned");
    }
  },
  restart: async () => {
    apply([Event.cases.woke.make({ busy: true })]);
    world = {
      ...world,
      tool: lockOf(session) === "exec" ? "cut" : "idle",
      pull: "none",
      push: "none",
      stuck: false,
    };
    pulling = Option.none();
    pushing = Option.none();
    tools = make();
    log("Restart");
  },
  serve: async () => {
    running = tools.sandbox.serve({ command: "npx vite" });
    await flush();
  },
  push: async () => {
    world = {
      ...world,
      under: world.under || world.proc === "live",
      stale: false,
      push: "none",
    };
    log("Push");
    Option.map(pushing, (done) => done.resolve(1));
    pushing = Option.none();
    await flush();
  },
  ship: async () => {
    const decision = asks(Command.cases.ship.make({ key: "ship" }));

    if (Decision.guards.append(decision)) {
      apply(decision.events);
      log("Ship");
    }
  },
  committed: async () => {
    apply([Event.cases.ship_committed.make({ key: "ship", head: "shipped" })]);
    log("Committed");
  },
};

const story = [
  steps.write,
  steps.take,
  steps.write,
  steps.change,
  async () => steps.exit(true),
  steps.land,
  steps.write,
  steps.take,
  steps.change,
  async () => steps.exit(false),
  steps.write,
  steps.drop,
  steps.write,
  steps.take,
  steps.fail,
  steps.land,
  steps.serve,
  steps.take,
  steps.push,
  steps.change,
  async () => steps.exit(false),
  steps.late,
  steps.write,
  steps.land,
  steps.write,
  steps.take,
  steps.change,
  async () => {
    await steps.deadline(0);
    await steps.deadline(DEADLINE);
    await steps.deadline(DEADLINE + GRACE);

    const { outcome } = await steps.expire("Expired");

    await steps.land();

    const settled = await outcome;

    apply([Event.cases.exec_ended.make({ exec: exec(), outcome: settled })]);
    ended(settled);
  },
  steps.write,
  steps.stuck,
  steps.take,
  steps.change,
  steps.restart,
  steps.write,
  async () => {
    await steps.deadline(0);

    const { outcome } = await steps.expire("Reconcile");

    await steps.land();

    const settled = await outcome;

    apply(reconcile(session, settled));
    ended(settled);
  },
  steps.serve,
  steps.push,
  steps.ship,
  steps.write,
  steps.committed,
  steps.write,
];

for (const step of story) {
  await step();
}

process.stdout.write(
  lines
    .map((line) => JSON.stringify(line))
    .join("\n")
    .concat("\n"),
);
