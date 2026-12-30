import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { Option } from "effect";
import type { Setup } from "../protocol/session.ts";
import { checkoutBox } from "./box.ts";
import type { Box, Run, RunEvent, RunOptions, ServeCall, Stop } from "./exec.ts";
import { CHECK, DEADLINE, GRACE, SETTLE, createExecTools, lockHost, tailOf } from "./exec.ts";
import { decide, fold } from "./fold.ts";
import { ROOT } from "./root.ts";
import { SCRIPTS } from "./sandbox.ts";
import type { Process } from "./sandbox.ts";
import type { Observed, State } from "./state.ts";
import { Command, Decision, Event, initial } from "./state.ts";

type Next = IteratorResult<RunEvent, undefined>;

const quiet = { busy: false, answered: true, changes: true, ahead: false } satisfies Observed;

const ready = [
  Event.cases.created.make({ repo: "Yeshwanthyk/raiden-fixture", branch: "main", key: "create" }),
  Event.cases.cloned.make({ head: "base", defaultBranch: "main" }),
].reduce(fold, initial);

const drained = async () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const stream = (id: string) => {
  const queue: Array<Next | Error> = [];

  const waiting: Array<PromiseWithResolvers<Next>> = [];

  const deliver = () => {
    while (queue.length > 0 && waiting.length > 0) {
      const item = queue.shift();

      const next = waiting.shift();

      if (item instanceof Error) {
        next?.reject(item);
      } else if (item !== undefined) {
        next?.resolve(item);
      }
    }
  };

  const send = (...items: ReadonlyArray<Next | Error>) => {
    queue.push(...items);
    deliver();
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

  const kills: Array<string> = [];

  const run: Run = {
    id,
    events: () => iterable,
    kill: async () => {
      kills.push(id);
      send({ done: false, value: { name: "exit", code: 143 } }, { done: true, value: undefined });
    },
  };

  return {
    run,
    kills,
    say: (value: string) => send({ done: false, value: { name: "stdout", value } }),
    exit: (code: number, stopped?: Stop) =>
      send(
        { done: false, value: { name: "exit", code, stopped } },
        { done: true, value: undefined },
      ),
    fail: (error: Error) => send(error),
  };
};

type Pull = "lands" | "fails" | "hangs" | "stuck";

const world = (
  options: {
    readonly pull?: Pull;
    readonly save?: Promise<number>;
    readonly kill?: () => Promise<void>;
    readonly push?: "hangs";
    readonly exec?: "throws";
    readonly modules?: "missing";
    readonly port?: "silent";
    readonly probes?: ReadonlyArray<"refused" | "silent">;
    readonly ready?: number;
    readonly setup?: ReadonlyArray<string>;
    readonly box?: Box;
  } = {},
) => {
  const probes = [...(options.probes ?? [])];

  let state: State = ready;

  const steps: Array<string> = [];

  const appended: Array<Event> = [];

  const runs: Array<ReturnType<typeof stream>> = [];

  const lock = lockHost({
    state: () => state,
    decide: (command) => decide(state, quiet, command),
    append: (events) => {
      state = events.reduce(fold, state);
      appended.push(...events);

      for (const event of events) {
        steps.push(
          Event.guards.exec_ended(event) ? `release:${event.outcome}` : String(event._tag),
        );
      }
    },
  });

  const box: Box = {
    exec: async (command: string, options_: RunOptions) => {
      steps.push(options_.base === undefined ? `exec:${command}` : `serve:${command}`);

      if (options.exec === "throws") {
        throw new Error("spawn failed");
      }

      const made = stream(options_.id ?? `server-${runs.length}`);

      runs.push(made);

      return made.run;
    },
    kill: async (exec) => {
      steps.push(`kill:${exec}`);
      await options.kill?.();
    },
    installed: async (cwd) => {
      steps.push(`installed:${cwd}`);

      return options.modules !== "missing";
    },
    push: async () => {
      steps.push("push");

      if (options.push === "hangs") {
        await Promise.withResolvers<never>().promise;
      }

      return 1;
    },
    pull: async (signal) => {
      steps.push("pull");

      if (options.save !== undefined) {
        return options.save;
      }

      if (options.pull === "fails") {
        throw new Error("ESYNC");
      }

      if (options.pull === "stuck") {
        await Promise.withResolvers<never>().promise;
      }

      if (options.pull === "hangs") {
        await new Promise((resolve) => {
          signal.addEventListener("abort", resolve, { once: true });
        });
        await drained();
        steps.push("pull-aborted");
      }

      return 1;
    },
    destroy: async () => {
      steps.push("destroy");
    },
    fetchPort: async () => {
      const probe = options.port ?? probes.shift();

      if (probe === "refused") {
        throw new Error("connection refused");
      }

      return probe === "silent" ? Promise.withResolvers<Response>().promise : new Response("ok");
    },
  };

  const reasons = [...(options.setup ?? [])];

  const setups: Array<Setup> = [];

  const kept: Array<ServeCall> = [];

  const prepare = {
    due: async () => Option.filter(Option.fromUndefinedOr(reasons.shift()), (why) => why !== ""),
    exec: async (id: string) => {
      steps.push(`setup:${id}`);

      const made = stream(id);

      runs.push(made);

      return made.run;
    },
  } satisfies Box["setup"];

  const tools = createExecTools(
    lock.host,
    Option.some({
      description: "Container.",
      box: options.box ?? (options.setup === undefined ? box : { ...box, setup: prepare }),
      settle: options.box === undefined && options.save === undefined ? 20 : SETTLE,
      ready: options.ready ?? 20,
      done: (setup) => setups.push(setup),
      kept: (call) => kept.push(call),
    }),
  );

  const output: Array<string> = [];

  const api = { output: (chunk: string) => output.push(chunk) };

  if (Option.isNone(tools.container)) {
    return expect.unreachable("container tools are configured");
  }

  return {
    tools,
    sandbox: tools.container.value,
    lock,
    steps,
    appended,
    runs,
    output,
    api,
    setups,
    kept,
    state: () => state,
    asks: (command: Command) => decide(state, quiet, command),
  };
};

type Sandbox = ReturnType<typeof world>["sandbox"];

type Reply = Awaited<ReturnType<Sandbox["run"]>> | Awaited<ReturnType<Sandbox["serve"]>>;

const text = (result: Reply) => JSON.stringify(result);

describe("container tool", () => {
  it("settles, then releases the lock with the pull's outcome", async () => {
    const at = world();

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.say("ok");
    at.runs[0]?.exit(0);

    const result = await running;

    expect(result.isError).toBe(false);
    expect(at.output.join("")).toBe("ok\n[exit 0]");
    expect(at.steps).toEqual([
      "exec_started",
      "exec:npm test",
      "kill:e1",
      "pull",
      "release:pulled",
    ]);
    expect(at.lock.host.writable()).toBe(true);
  });

  it("destroys the container and keeps the streamed output when the pull fails", async () => {
    const at = world({ pull: "fails" });

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.say("built");
    at.runs[0]?.exit(0);

    const result = await running;

    expect(result.isError).toBe(true);
    expect(at.output.join("")).toContain("built");
    expect(at.output.join("")).toContain("could not all be pulled back");
    expect(at.steps).toEqual([
      "exec_started",
      "exec:npm test",
      "kill:e1",
      "pull",
      "destroy",
      "release:lost",
    ]);
  });

  it("aborts a pull that runs past the settle time and waits for it before releasing", async () => {
    const at = world({ pull: "hangs" });

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.exit(0);
    await running;

    expect(at.steps.slice(2)).toEqual([
      "kill:e1",
      "pull",
      "destroy",
      "pull-aborted",
      "release:lost",
    ]);
  });

  it("releases as lost when an aborted pull still never ends", async () => {
    const at = world({ pull: "stuck" });

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.exit(0);

    const result = await running;

    expect(result.isError).toBe(true);
    expect(at.steps.slice(2)).toEqual(["kill:e1", "pull", "destroy", "release:lost"]);
    expect(at.lock.host.writable()).toBe(true);
  });

  it("settles and releases when the command throws", async () => {
    const at = world({ exec: "throws" });

    const result = await at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    expect(result.isError).toBe(true);
    expect(at.output.join("")).toContain("spawn failed");
    expect(at.steps).toEqual([
      "exec_started",
      "exec:npm test",
      "kill:e1",
      "pull",
      "release:pulled",
    ]);
  });

  it("settles and releases when the stream breaks", async () => {
    const at = world();

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.say("half");
    at.runs[0]?.fail(new Error("transport"));

    const result = await running;

    expect(result.isError).toBe(true);
    expect(at.output.join("")).toContain("half");
    expect(at.output.join("")).toContain("transport");
    expect(at.steps.at(-1)).toBe("release:pulled");
  });

  it("refuses without spawning while another command holds the lock", async () => {
    const at = world();

    const first = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();

    const second = await at.sandbox.run({ command: "npm run build" }, "e2", at.api, undefined);

    expect(second.isError).toBe(true);
    expect(text(second)).toContain("holds the workspace");
    expect(at.steps.filter((step) => step.startsWith("exec:"))).toEqual(["exec:npm test"]);
    expect(Option.isNone(await at.sandbox.deadline("e2", Date.now()))).toBe(true);

    at.runs[0]?.exit(0);
    await first;
  });
});

describe("setting the repository up", () => {
  it("runs setup in a turn of its own before the command, then not again", async () => {
    const at = world({ setup: ["first command in this sandbox", ""] });

    const first = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.say("installed");
    at.runs[0]?.exit(0);
    await drained();
    at.runs[1]?.say("ok");
    at.runs[1]?.exit(0);

    expect((await first).isError).toBe(false);
    expect(at.steps).toEqual([
      "exec_started",
      "setup:e1-setup",
      "kill:e1-setup",
      "pull",
      "release:pulled",
      "exec_started",
      "exec:npm test",
      "kill:e1",
      "pull",
      "release:pulled",
    ]);
    expect(at.output.join("")).toBe("installed\n[setup finished in 0 s]\nok\n[exit 0]");
    expect(at.setups).toMatchObject([
      { code: 0, reason: "first command in this sandbox", tail: ["installed"] },
    ]);

    const second = at.sandbox.run({ command: "npm test" }, "e2", at.api, undefined);

    await drained();
    at.runs[2]?.exit(0);
    await second;

    expect(at.steps.filter((step) => step.startsWith("setup:"))).toEqual(["setup:e1-setup"]);
  });

  it("does not run the command after a failed setup, and runs it when told to skip", async () => {
    const at = world({ setup: ["first command in this sandbox", "still due"] });

    const failing = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.say("no such package");
    at.runs[0]?.exit(3);

    const result = await failing;

    expect(result).toMatchObject({ isError: true, details: { exit: 3 } });
    expect(at.output.join("")).toContain("no such package");
    expect(at.output.join("")).toContain('pass setup: "skip"');
    expect(at.steps).not.toContain("exec:npm test");
    expect(at.setups).toMatchObject([{ code: 3, tail: ["no such package"] }]);
    expect(at.lock.host.writable()).toBe(true);

    const skipping = at.sandbox.run({ command: "cat log", setup: "skip" }, "e2", at.api, undefined);

    await drained();
    at.runs[1]?.exit(0);

    expect((await skipping).isError).toBe(false);
    expect(at.steps.filter((step) => step.startsWith("setup:"))).toEqual(["setup:e1-setup"]);
  });

  it("kills setup and never starts the command when the turn is stopped", async () => {
    const at = world({ setup: ["first command in this sandbox"] });

    const stop = new AbortController();

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, stop.signal);

    await drained();
    stop.abort();

    expect((await running).isError).toBe(true);
    expect(at.runs[0]?.kills).toEqual(["e1-setup"]);
    expect(at.steps).not.toContain("exec:npm test");
    expect(at.setups).toMatchObject([{ code: 143 }]);
  });

  it("records a setup whose files were lost as unfinished", async () => {
    const at = world({ setup: ["first command in this sandbox"], pull: "fails" });

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.exit(0);

    expect((await running).isError).toBe(true);
    expect(at.steps).not.toContain("exec:npm test");
    expect(at.setups).toMatchObject([{ code: null }]);
  });

  it.each([true, false])(
    "waits through a command before preview startup, setup due %s",
    async (due) => {
      const at = world(due ? { setup: ["first install"] } : {});
      expect(await at.lock.host.take("active", "build")).toBe(true);
      const preview = at.sandbox.serve({ command: "vite" }, { queueMs: SETTLE });
      await drained();
      at.lock.host.release("stale", "pulled");
      await drained();
      expect(at.runs).toHaveLength(0);
      at.lock.host.release("active", "pulled");
      await drained();

      if (due) {
        expect(at.steps).toContainEqual(expect.stringMatching(/^setup:/u));
        at.runs[0]?.exit(0);
      }

      expect(text(await preview)).toContain("answers 200");
      expect(at.steps.filter((step) => step === "serve:vite")).toHaveLength(1);
    },
  );

  it("shares concurrent preview starts and honors a later explicit restart", async () => {
    const at = world();
    expect(await at.lock.host.take("active", "build")).toBe(true);
    const launch = async () => at.sandbox.serve({ command: "vite" }, { queueMs: SETTLE });
    const both = Promise.all([launch(), launch()]);
    await drained();
    at.lock.host.release("active", "pulled");

    for (const result of await both) {
      expect(text(result)).toContain("answers 200");
    }

    expect(at.runs).toHaveLength(1);
    expect(at.runs[0]?.kills).toEqual([]);
    expect(text(await launch())).toContain("Restarted");
    expect(at.runs).toHaveLength(2);
  });

  it("expires a preview wait without releasing or replaying the active command", async () => {
    const at = world();
    expect(await at.lock.host.take("active", "build")).toBe(true);

    const preview = await at.sandbox.serve({ command: "vite" }, { queueMs: 1 });
    expect(text(preview)).toContain("still busy");
    expect(await at.lock.host.take("other", "test")).toBe(false);
    at.lock.host.release("active", "pulled");
    await drained();
    expect(at.runs).toHaveLength(0);
  });

  it("does not launch a canceled preview on a later release", async () => {
    const at = world();
    const cancel = new AbortController();
    expect(await at.lock.host.take("active", "build")).toBe(true);

    const preview = at.sandbox.serve(
      { command: "vite" },
      { queueMs: SETTLE, signal: cancel.signal },
    );

    await drained();
    cancel.abort();
    expect(text(await preview)).toContain("canceled");
    at.lock.host.release("active", "pulled");
    await drained();
    expect(at.runs).toHaveLength(0);
  });

  it("sets up before a server starts, and keeps the call that answered", async () => {
    const at = world({ setup: ["first command in this sandbox", "again"] });

    const serving = at.sandbox.serve({ command: "npx vite" }, { api: at.api });

    await drained();
    at.runs[0]?.say("installed");
    at.runs[0]?.exit(0);

    expect(text(await serving)).toContain("answers 200");
    expect(at.output.join("")).toContain("installed");
    expect(at.steps.filter((step) => /^(?:setup|serve):/u.test(step))).toEqual([
      expect.stringContaining("setup:"),
      "serve:npx vite",
    ]);
    expect(at.kept).toEqual([{ command: "npx vite", port: 5173 }]);

    const failing = at.sandbox.serve({ command: "npx vite" }, { api: at.api });

    await drained();
    at.runs[2]?.say("registry down");
    at.runs[2]?.exit(1);

    const result = text(await failing);

    expect(result).toContain("Setup failed, so the server did not start.");
    expect(result).toContain("registry down");
    expect(at.kept).toHaveLength(1);
  });

  it("starts a server without setup when told to skip", async () => {
    const at = world({ setup: ["first command in this sandbox"], modules: "missing" });

    const result = await at.sandbox.serve({ command: "npx vite", setup: "skip" });

    expect(text(result)).toContain("answers 200");
    expect(at.steps.filter((step) => /^(?:setup|exec):/u.test(step))).toEqual([]);
  });

  it("runs on request even when nothing is due, and says when it took the lock", async () => {
    const at = world({ setup: [] });

    const taken = Promise.withResolvers<undefined>();

    const stop = new AbortController();

    const asked = at.sandbox.setup(() => taken.resolve(undefined), stop.signal);

    await taken.promise;

    expect(at.state()).toMatchObject({ phase: { lock: { command: "setup" } } });

    const second = await at.sandbox.setup(() => undefined, stop.signal);

    expect(text(second)).toContain("holds the workspace");

    await drained();
    at.runs[0]?.exit(0);
    await asked;

    expect(at.setups).toMatchObject([{ code: 0, reason: "asked for" }]);

    const stopped = at.sandbox.setup(() => undefined, stop.signal);

    await drained();
    stop.abort();
    await stopped;

    expect(at.setups.at(-1)).toMatchObject({ code: 143 });
    expect(at.lock.host.writable()).toBe(true);
  });
});

describe("lock while a container command runs", () => {
  it("refuses file writes, pull, serve and preview, and frees them after release", async () => {
    const at = world();

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();

    expect(at.lock.host.writable()).toBe(false);
    expect(Decision.guards.wait(at.asks(Command.cases.write.make({})))).toBe(true);

    expect(
      Decision.guards.append(at.asks(Command.cases.pull.make({ key: "pull", machine: "mbp" }))),
    ).toBe(false);
    expect(
      await at.lock.preview(
        { push: async () => 1, destroy: async () => undefined },
        20,
        () => true,
      ),
    ).toBe("busy");
    expect(Option.isNone(await at.lock.rest(async () => at.steps.push("rest")))).toBe(true);
    expect(at.steps).not.toContain("rest");
    expect(text(await at.sandbox.serve({ command: "npx vite" }))).toContain("holds the workspace");

    at.runs[0]?.exit(0);
    await running;

    expect(at.lock.host.writable()).toBe(true);
    expect(
      Decision.guards.append(at.asks(Command.cases.pull.make({ key: "pull", machine: "mbp" }))),
    ).toBe(true);
  });

  it("makes take wait for a preview push that passed its check", async () => {
    const at = world();

    const push = Promise.withResolvers<number>();

    const previewing = at.lock.preview(
      {
        push: async () => {
          at.steps.push("push-start");

          const pushed = await push.promise;

          at.steps.push("push-landed");

          return pushed;
        },
        destroy: async () => undefined,
      },
      1000,
      () => true,
    );

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();

    expect(at.steps).toEqual(["push-start"]);

    push.resolve(1);

    expect(await previewing).toBe("pushed");

    await drained();

    expect(at.steps).toEqual(["push-start", "push-landed", "exec_started", "exec:npm test"]);

    at.runs[0]?.exit(0);
    await running;
  });

  it("destroys the container and frees the lock when a preview push never lands", async () => {
    const at = world();

    const steps: Array<string> = [];

    const pushed = await at.lock.preview(
      {
        push: async () => Promise.withResolvers<number>().promise,
        destroy: async () => {
          steps.push("destroy");
        },
      },
      20,
      () => true,
    );

    expect(pushed).toBe("lost");
    expect(steps).toEqual(["destroy"]);
    expect(await at.lock.host.take("e1", "npm test")).toBe(true);
  });

  it("never pushes a preview into a sandbox that is off", async () => {
    const at = world();

    const pushed = await at.lock.preview(
      {
        push: async () => at.steps.push("push"),
        destroy: async () => undefined,
      },
      20,
      () => false,
    );

    expect(pushed).toBe("asleep");
    expect(at.steps).toEqual([]);
  });

  it("stops servers, pulls files and closes before it destroys a resting sandbox", async () => {
    const at = world();

    await at.sandbox.serve({ command: "npx vite" });
    at.steps.length = 0;

    const rested = await at.lock.rest(async () =>
      at.sandbox.rest(async () => {
        at.steps.push("close");
      }, "keep"),
    );

    expect(rested).toStrictEqual(Option.some(true));
    expect(at.runs[0]?.kills).toEqual(["server-0"]);
    expect(at.steps).toEqual(["pull", "close", "destroy"]);
    expect(at.tools.servers().map((server) => server.state)).toEqual(["stopped"]);
  });

  it.each(["fails", "stuck"] as const)(
    "keeps a resting sandbox whose pull %s until its files may be dropped",
    async (pull) => {
      const at = world({ pull });

      const close = async () => {
        at.steps.push("close");
      };

      expect(await at.sandbox.rest(close, "keep")).toBe(false);
      expect(at.steps).toEqual(["pull"]);
      expect(await at.sandbox.rest(close, "drop")).toBe(true);
      expect(at.steps).toEqual(["pull", "pull", "close", "destroy"]);
    },
  );

  it("makes a command wait for a rest that passed its check", async () => {
    const at = world();

    const resting = Promise.withResolvers<boolean>();

    const rest = at.lock.rest(async () => resting.promise);

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    expect(at.steps).toEqual([]);
    resting.resolve(true);
    await rest;
    await drained();
    expect(at.steps).toEqual(["exec_started", "exec:npm test"]);
    at.runs[0]?.exit(0);
    await running;
  });

  it("logs exec_ended once when two settlers release the same command", async () => {
    const at = world();

    expect(await at.lock.host.take("e1", "npm test")).toBe(true);

    at.lock.host.release("e1", "pulled");
    at.lock.host.release("e1", "lost");

    expect(at.appended.filter((event) => Event.guards.exec_ended(event))).toHaveLength(1);
  });
});

describe("deadline", () => {
  it("kills, then takes the settle from a stream that never ends, and the late finalize does nothing", async () => {
    const at = world();

    const start = Date.now();

    const running = at.sandbox.run({ command: "npm run dev" }, "e1", at.api, undefined);

    await drained();

    const early = await at.sandbox.deadline("e1", start);

    expect(Option.getOrNull(early)).toBeGreaterThanOrEqual(start + DEADLINE);

    const later = start + DEADLINE + 10_000;

    expect(Option.getOrNull(await at.sandbox.deadline("e1", later))).toBe(later + GRACE);
    expect(at.steps.at(-1)).toBe("kill:e1");
    expect(Option.getOrNull(await at.sandbox.deadline("e1", later + 1))).toBe(later + GRACE);
    expect(Option.isNone(await at.sandbox.deadline("e1", later + GRACE))).toBe(true);
    expect(Option.getOrNull(await at.sandbox.deadline("e1", later + GRACE + 1))).toBe(
      later + GRACE + 1 + 5000,
    );

    expect(await at.sandbox.expire("e1", 0)).toBe("pulled");
    expect(at.steps.slice(-3)).toEqual(["kill:e1", "pull", "destroy"]);
    at.lock.host.release("e1", "pulled");

    const before = at.steps.length;

    at.runs[0]?.exit(143);

    const result = await running;

    expect(result.isError).toBe(true);
    expect(at.output.join("")).toContain("ran past its deadline of 10 minutes");
    expect(at.steps.length).toBe(before);
    expect(Option.isNone(await at.sandbox.deadline("e1", later + GRACE + 2))).toBe(true);
  });
});

describe("deadline while the command settles", () => {
  it("leaves a slow save to the command that ended during the kill", async () => {
    const kill = Promise.withResolvers<void>();

    const save = Promise.withResolvers<number>();

    const at = world({ kill: async () => kill.promise, save: save.promise });

    const later = Date.now() + DEADLINE + 10_000;

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();

    const killing = at.sandbox.deadline("e1", later);

    at.runs[0]?.exit(143);
    await drained();
    kill.resolve();
    await killing;

    expect(Option.getOrNull(await at.sandbox.deadline("e1", later + GRACE))).toBe(
      later + GRACE + CHECK,
    );

    save.resolve(1);
    await running;

    expect(at.steps.slice(2)).toEqual(["kill:e1", "kill:e1", "pull", "release:pulled"]);
  });

  it("does not bring back a command that finished during the kill", async () => {
    const slow = Promise.withResolvers<void>();

    const quick = Promise.withResolvers<void>();

    const waits = [slow.promise, quick.promise];

    const at = world({ kill: async () => waits.shift() });

    const later = Date.now() + DEADLINE + 10_000;

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();

    const killing = at.sandbox.deadline("e1", later);

    at.runs[0]?.exit(143);
    quick.resolve();
    await running;
    slow.resolve();
    await killing;

    expect(Option.isNone(await at.sandbox.deadline("e1", later + GRACE))).toBe(true);
    expect(Option.isNone(await at.sandbox.deadline("e1", later + GRACE + CHECK))).toBe(true);
    expect(at.steps.filter((step) => step === "pull")).toHaveLength(1);
  });

  it("still settles after the grace when the kill fails", async () => {
    const at = world({
      kill: async () => {
        throw new Error("no sandbox");
      },
    });

    const later = Date.now() + DEADLINE + 10_000;

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();

    expect(Option.getOrNull(await at.sandbox.deadline("e1", later))).toBe(later + GRACE);
    expect(Option.isNone(await at.sandbox.deadline("e1", later + GRACE))).toBe(true);

    at.runs[0]?.exit(143);
    await running;
  });

  it.each([
    [60_000, "1 minute"],
    [120_000, "2 minutes"],
  ])("says a limit of %i ms as %s", async (ms, words) => {
    const at = world();

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined);

    await drained();
    at.runs[0]?.exit(143, { by: "deadline", ms });
    await running;

    expect(at.output.join("")).toContain(`[stopped after ${words}: the command limit]`);
  });
});

const roots: Array<string> = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const streamOf = (from: Readable) =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      from.on("data", (chunk: Uint8Array) => controller.enqueue(chunk));
      from.on("end", () => controller.close());
    },
    cancel: () => {
      from.removeAllListeners();
      from.destroy();
    },
  });

const localScripts = ({ limit = DEADLINE, lag = 0, save = "lands" } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "raiden-exec-"));

  const runs = join(root, ".git/raiden/run");

  const logs = join(root, ".git/raiden/log");

  roots.push(root);
  mkdirSync(runs, { recursive: true });

  const children: Array<ChildProcessByStdio<null, Readable, Readable>> = [];

  const exec = async (argv: ReadonlyArray<string>) => {
    const [command = "true", ...args] = argv.map((arg) => (arg === ROOT ? root : arg));

    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });

    const exitCode = Promise.withResolvers<number>();

    children.push(child);
    child.on(args[1] === SCRIPTS.run ? "exit" : "close", (code) => {
      setTimeout(() => exitCode.resolve(code ?? 137), args[1] === SCRIPTS.run ? lag : 0);
    });

    return {
      stdout: streamOf(child.stdout),
      stderr: streamOf(child.stderr),
      exitCode: exitCode.promise,
      kill: () => child.kill(),
    } satisfies Process;
  };

  const open = () => {
    const box = checkoutBox({
      sandbox: {
        running: () => true,
        start: async () => undefined,
        exec,
        destroy: async () => undefined,
        fetchPort: async () => new Response("ok"),
      },
      wake: async () => undefined,
      epoch: () => 1,
      touch: () => undefined,
      commandExited: () => undefined,
      notice: () => Option.none(),
      save: async () => {
        if (save === "fails") {
          throw new Error("ESYNC");
        }
      },
      destroy: async () => undefined,
      unsaved: () => Option.none(),
    });

    return world({
      box: {
        ...box,
        setup: { due: async () => Option.none(), exec: box.setup.exec },
        exec: async (command, options) => box.exec(command, { ...options, timeoutMs: limit }),
      },
    });
  };

  return {
    open,
    running: () => readdirSync(runs),
    hangUp: () => {
      for (const child of children) {
        child.stdout.destroy();
        child.stderr.destroy();
      }
    },
    logs: () => readdirSync(logs),
    log: (id: string) => readFileSync(join(logs, id), "utf8"),
  };
};

const HANGS = "echo up; sleep 30";

const started = async (at: ReturnType<typeof world>) =>
  vi.waitFor(() => expect(at.output.join("")).toContain("up\n"), 5000);

describe("what stopped a command", () => {
  it("names the limit when the timer stops it", async () => {
    const at = localScripts({ limit: 500 }).open();

    const result = await at.sandbox.run({ command: HANGS }, "e1", at.api, undefined);

    expect(result).toMatchObject({ isError: true, details: { exit: 143 } });
    expect(at.output.join("")).toBe(
      "up\n\n[stopped after 0.5 seconds: the command limit]\n[exit 143]",
    );
  });

  it("names the limit when the alarm stops it", async () => {
    const at = localScripts().open();

    const running = at.sandbox.run({ command: HANGS }, "e1", at.api, undefined);

    await started(at);
    await at.sandbox.deadline("e1", Date.now() + DEADLINE);

    expect((await running).isError).toBe(true);
    expect(at.output.join("")).toBe(
      "up\n\n[stopped after 10 minutes: the command limit]\n[exit 143]",
    );
  });

  it("does not blame the limit when the turn is stopped", async () => {
    const at = localScripts().open();

    const stop = new AbortController();

    const running = at.sandbox.run({ command: HANGS }, "e1", at.api, stop.signal);

    await started(at);
    stop.abort();

    expect((await running).isError).toBe(true);
    expect(at.output.join("")).toBe("up\n\n[stopped: the turn was stopped]\n[exit 143]");
  });

  it.each([
    ["ignores the first signal", "trap '' TERM; echo up; while :; do sleep 0.1; done", 137],
    [
      "exits 0 when signalled",
      "exec 2> /dev/null; trap 'exit 0' TERM; echo up; while :; do sleep 0.1; done",
      0,
    ],
  ])("names the limit for a command that %s", async (_, command, exit) => {
    const at = localScripts({ limit: 500 }).open();

    const result = await at.sandbox.run({ command }, "e1", at.api, undefined);

    expect(result).toMatchObject({ isError: true, details: { exit } });
    expect(at.output.join("")).toBe(
      `up\n\n[stopped after 0.5 seconds: the command limit]\n[exit ${exit}]`,
    );
  });

  it.each([0, 143])(
    "reports the command's own exit %i when it ended just before both stops",
    async (code) => {
      const here = localScripts({ limit: 600, lag: 1500 });

      const at = here.open();

      const running = at.sandbox.run({ command: `echo up; exit ${code}` }, "e1", at.api, undefined);

      await started(at);
      await vi.waitFor(() => expect(here.running()).toEqual([]), 5000);
      await at.sandbox.deadline("e1", Date.now() + DEADLINE);

      expect((await running).isError).toBe(code !== 0);
      expect(at.output.join("")).toBe(`up\n\n[exit ${code}]`);
    },
  );

  it("stops a command left by a restarted Session without calling it a deadline", async () => {
    const here = localScripts();

    const before = here.open();

    const running = before.sandbox.run({ command: HANGS }, "e1", before.api, undefined);

    await started(before);

    const after = here.open();

    expect(Option.isNone(await after.sandbox.deadline("e1", Date.now()))).toBe(true);
    expect(await after.sandbox.expire("e1", 0)).toBe("pulled");
    await running;
    expect(here.running()).toEqual([]);
    expect(before.output.join("")).toBe("up\n\n[exit 143]");
  });
});

const shownOf = (result: Reply) =>
  "output" in result ? result.output.map((part) => part.text).join("") : undefined;

const NOISE = "yes 'all is well' | head -5000";

describe("long output", () => {
  it.each([
    ["last", `${NOISE}; echo 'Error: at the end'; exit 3`],
    ["first", `echo 'Error: at the start'; ${NOISE}; exit 3`],
  ])("shows the model an error on the %s line and where the rest is", async (_, command) => {
    const here = localScripts();

    const at = here.open();

    const result = await at.sandbox.run({ command }, "a/1", at.api, undefined, "model");

    const shown = shownOf(result) ?? "";

    const whole = here.log("a%2F1");

    const left = Number(/\[(\d+) characters left out/.exec(shown)?.[1]);

    expect(result).toMatchObject({ isError: true, details: { exit: 3 } });
    expect(shown).toMatch(/Error: at the (start|end)/);
    expect(shown).toContain(`${ROOT}/.git/raiden/log/a%2F1`);
    expect(shown.endsWith("\n[exit 3]")).toBe(true);
    expect(shown.length).toBeLessThan(8500);
    expect(shown.split("\n").filter((line) => line.includes("left out"))).toHaveLength(1);
    expect(whole.split("\n").filter((line) => line !== "")).toHaveLength(5001);
    expect(shown.replace(/\[\d+ characters left out.*\]\n/, "")).toHaveLength(
      whole.length + "\n[exit 3]".length - left,
    );
  });

  it("keeps a single long line's two ends", async () => {
    const at = localScripts().open();

    const command = "printf A; yes x | head -20000 | tr -d '[:space:]'; printf Z";

    const shown = shownOf(await at.sandbox.run({ command }, "e1", at.api, undefined, "model"));

    expect(shown).toMatch(/^Ax{1999}\n\[12011 characters left out.*\]\nx+Z\n\[exit 0\]$/);
  });

  it("leaves a script the whole output", async () => {
    const at = localScripts().open();

    const result = await at.sandbox.run({ command: NOISE }, "e1", at.api, undefined, "tools");

    expect("output" in result).toBe(false);
    expect(at.output.join("")).toBe(`${"all is well\n".repeat(5000)}\n[exit 0]`);
  });

  it("leaves short output alone", async () => {
    const at = localScripts().open();

    const result = await at.sandbox.run({ command: "echo ok" }, "e1", at.api, undefined, "model");

    expect("output" in result).toBe(false);
    expect(at.output.join("")).toBe("ok\n\n[exit 0]");
  });

  it("does not shorten output that no log holds", async () => {
    const at = world({ pull: "fails" });

    const running = at.sandbox.run({ command: "npm test" }, "e1", at.api, undefined, "model");

    await drained();
    at.runs[0]?.say("x".repeat(20_000));
    at.runs[0]?.exit(0);

    expect("output" in (await running)).toBe(false);
  });

  it("does not point to a log that was lost with the sandbox", async () => {
    const at = localScripts({ save: "fails" }).open();

    const result = await at.sandbox.run({ command: NOISE }, "e1", at.api, undefined, "model");

    expect(result.isError).toBe(true);
    expect("output" in result).toBe(false);
  });

  it("says when the limit stopped it", async () => {
    const at = localScripts({ limit: 1000 }).open();

    const command = `${NOISE}; sleep 30`;

    const shown = shownOf(await at.sandbox.run({ command }, "e1", at.api, undefined, "model"));

    expect(shown).toContain("characters left out");
    expect(shown).toMatch(/\[stopped after 1 second: the command limit\]\n\[exit 143\]$/);
  });
});

describe("command log", () => {
  it("keeps being written after the Session that started the command is gone", async () => {
    const here = localScripts();

    const before = here.open();

    const command = "echo up; sleep 0.3; echo later; sleep 0.1; echo worse >&2; sleep 30";

    const running = before.sandbox.run({ command }, "e1", before.api, undefined);

    await started(before);
    here.hangUp();
    await vi.waitFor(() => expect(here.log("e1")).toBe("up\nlater\nworse\n"), 5000);

    expect(await here.open().sandbox.expire("e1", 0)).toBe("pulled");
    await running;
    expect(here.log("e1")).toBe("up\nlater\nworse\n");
  });

  it("keeps the two ends of a log past its bound", async () => {
    const here = localScripts();

    const at = here.open();

    await at.sandbox.run({ command: "seq 1 700000" }, "e1", at.api, undefined);

    const log = here.log("e1");

    expect(log.length).toBeLessThan(2_000_100);
    expect(log.startsWith("1\n2\n")).toBe(true);
    expect(log).toContain("\n[raiden left out the middle of this log]\n");
    expect(log.endsWith("\n700000\n")).toBe(true);
  });

  it("keeps the last 20 logs", async () => {
    const here = localScripts();

    const at = here.open();

    for (const id of Array.from({ length: 22 }, (_, index) => `e${index}`)) {
      await at.sandbox.run({ command: `echo ${id}` }, id, at.api, undefined);
    }

    expect(here.logs()).toHaveLength(20);
    expect(here.logs()).not.toContain("e0");
    expect(here.logs()).not.toContain("e1");
    expect(here.log("e21")).toBe("e21\n");
  });

  it("does not wait for what a command left running", async () => {
    const at = localScripts().open();

    const from = Date.now();

    const result = await at.sandbox.run({ command: "sleep 20 & echo $!" }, "e1", at.api, undefined);

    process.kill(Number(at.output.join("").split("\n")[0]));

    expect(result.isError).toBe(false);
    expect(Date.now() - from).toBeLessThan(10_000);
  });
});

describe("expire", () => {
  it("drops the container without another pull after two settles that never finished", async () => {
    const at = world();

    expect(await at.sandbox.expire("e1", 1)).toBe("pulled");
    expect(at.steps).toEqual(["kill:e1", "pull", "destroy"]);
    expect(await at.sandbox.expire("e1", 2)).toBe("lost");
    expect(at.steps.slice(3)).toEqual(["destroy"]);
  });
});

describe("serve", () => {
  it("refuses the container's control port", async () => {
    const at = world();

    expect(text(await at.sandbox.serve({ command: "x", port: 8080 }))).toContain("other than 8080");
    expect(text(await at.sandbox.serve({ command: "x", port: 80 }))).toContain("from 1024");
    expect(at.steps).toEqual([]);
  });

  it("pushes, then starts the server with its preview base", async () => {
    const at = world();

    const result = await at.sandbox.serve({ command: "npx vite" });

    expect(at.steps).toEqual(["push", "installed:/workspace", "serve:npx vite"]);
    expect(text(result)).toContain("served from /.");
    expect(text(result)).toContain("answers 200");
    expect(at.tools.servers()).toEqual([
      { port: 5173, command: "npx vite", state: "serving", tail: [] },
    ]);
  });

  it("refuses to start a server whose packages the container lost", async () => {
    const at = world({ modules: "missing" });

    const result = await at.sandbox.serve({ command: "npx vite", cwd: "app" });

    expect(at.steps).toEqual(["push", "installed:/workspace/app"]);
    expect(text(result)).toContain("/workspace/app has a package.json but no node_modules");
    expect(text(result)).toContain("Run npm install");
    expect(at.tools.servers()).toEqual([]);
  });

  it("reports a server that exits before it answers, with its last output", async () => {
    const at = world({ port: "silent" });

    const serving = at.sandbox.serve({ command: "npx vite" });

    await drained();
    at.runs[0]?.say("Could not resolve '@vitejs/plugin-react'\n");
    at.runs[0]?.exit(1);

    const result = await serving;

    expect(text(result)).toContain("never answered: the server exited 1");
    expect(text(result)).toContain("Could not resolve '@vitejs/plugin-react'");
    expect(at.tools.servers().map(({ state }) => state)).toEqual(["stopped"]);
  });

  it("waits past the settle time for a server that is slow to answer", async () => {
    const at = world({ probes: ["refused"], ready: 5000 });

    expect(text(await at.sandbox.serve({ command: "npx vite" }))).toContain("answers 200");
  });

  it("says a server that is not up yet is starting, with its last output", async () => {
    const at = world({ port: "silent", ready: 60_000 });

    const stop = new AbortController();

    const serving = at.sandbox.serve({ command: "npx vite" }, { signal: stop.signal });

    await drained();
    at.runs[0]?.say("Optimizing dependencies\n");
    await drained();
    stop.abort();

    const result = text(await serving);

    expect(result).toContain("starting, not ready");
    expect(result).toContain("Optimizing dependencies");
    expect(result).toContain("only the port");
    expect(at.tools.servers().map(({ state }) => state)).toEqual(["serving"]);
  });

  it("waits on a server already started when it is given only the port", async () => {
    const at = world({ probes: ["silent"] });

    expect(text(await at.sandbox.serve({ command: "npx vite" }))).toContain("not ready");

    const steps = [...at.steps];

    const result = text(await at.sandbox.serve({ port: 5173 }));

    expect(result).toContain("npx vite");
    expect(result).toContain("answers 200");
    expect(at.steps).toEqual(steps);
    expect(at.runs[0]?.kills).toEqual([]);
  });

  it("hears a server already started exit while it waits", async () => {
    const at = world({ port: "silent", ready: 60 });

    await at.sandbox.serve({ command: "npx vite" });

    const waiting = at.sandbox.serve({ port: 5173 });

    at.runs[0]?.exit(1);

    expect(text(await waiting)).toContain("never answered: the server exited 1");
  });

  it("asks for a command when no server runs on the port", async () => {
    const at = world();

    expect(text(await at.sandbox.serve({ port: 5173 }))).toContain("knows no server on port 5173");
    expect(at.steps).toEqual([]);

    await at.sandbox.serve({ command: "npx vite" });
    at.runs[0]?.say("Port in use\n");
    at.runs[0]?.exit(1);
    await drained();

    const result = text(await at.sandbox.serve({ port: 5173 }));

    expect(result).toContain("stopped");
    expect(result).toContain("Port in use");
    expect(at.runs).toHaveLength(1);
  });

  it("says when another start on the port replaced the server it waits on", async () => {
    const at = world({ probes: ["silent", "silent"], ready: 60 });

    await at.sandbox.serve({ command: "npx vite" });

    const waiting = at.sandbox.serve({ port: 5173 }, { wait: 60_000 });

    await at.sandbox.serve({ command: "npx vite --force" });

    expect(text(await waiting)).toContain("another start on the port replaced it");
  });

  it("ends the wait when the turn is stopped, and leaves the server running", async () => {
    const at = world({ port: "silent", ready: 60_000 });

    const stop = new AbortController();

    const serving = at.sandbox.serve({ command: "npx vite" }, { signal: stop.signal });

    await drained();
    stop.abort();

    expect(text(await serving)).toContain("starting, not ready");
    expect(at.runs[0]?.kills).toEqual([]);
  });

  it("destroys the container and starts nothing when the push never lands", async () => {
    const at = world({ push: "hangs" });

    const result = await at.sandbox.serve({ command: "npx vite" });

    expect(at.steps).toEqual(["push", "destroy"]);
    expect(text(result)).toContain("did not reach the container");
    expect(at.lock.host.writable()).toBe(true);
  });

  it("caps each tail line", () => {
    const [line] = tailOf([], `${"x".repeat(5000)}\n`);

    expect(line).toHaveLength(401);
    expect(line?.endsWith("…")).toBe(true);
  });

  it("keeps a bounded tail of the server's output", async () => {
    const at = world();

    await at.sandbox.serve({ command: "npx vite" });

    for (const line of Array.from({ length: 50 }, (_, index) => `line ${index}`)) {
      at.runs[0]?.say(`${line}\n`);
    }

    await drained();

    const [server] = at.tools.servers();

    expect(server?.tail).toHaveLength(40);
    expect(server?.tail.at(-1)).toBe("line 49");
    expect(server?.tail[0]).toBe("line 10");
  });

  it("kills the old server when serving again on the same port", async () => {
    const at = world();

    await at.sandbox.serve({ command: "npx vite" });

    const result = await at.sandbox.serve({ command: "npx vite --strictPort" });

    expect(at.runs[0]?.kills).toEqual(["server-0"]);
    expect(text(result)).toContain("Restarted");
    expect(at.tools.servers()).toEqual([
      { port: 5173, command: "npx vite --strictPort", state: "serving", tail: [] },
    ]);
  });

  it("marks the server stopped when it exits or the container is destroyed", async () => {
    const at = world();

    await at.sandbox.serve({ command: "npx vite" });
    await at.sandbox.serve({ command: "npx serve", port: 3000 });

    at.runs[0]?.exit(1);
    await drained();

    expect(at.tools.servers().map(({ port, state }) => [port, state])).toEqual([
      [5173, "stopped"],
      [3000, "serving"],
    ]);

    await at.sandbox.destroy();

    expect(at.tools.servers().map(({ state }) => state)).toEqual(["stopped", "stopped"]);
    expect(at.steps.at(-1)).toBe("destroy");
  });
});
