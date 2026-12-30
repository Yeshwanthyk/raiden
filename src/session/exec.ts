import { within } from "../core/within.ts";
import type {
  RuntimeExecOptions,
  SyncProgress,
  Workspace,
  WorkspaceRuntimeExecHandle,
} from "@cloudflare/computer";
import { sanitizeOutput } from "@earendil-works/chord/output";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { PREVIEW_BASE, portOf } from "./preview.ts";
import { fold, held } from "./fold.ts";
import { SETUP } from "../protocol/session.ts";
import type { Setup } from "../protocol/session.ts";
import { Command, Decision, Event } from "./state.ts";
import type { ExecOutcome, State } from "./state.ts";
import { ROOT } from "./root.ts";
import { fail, textOutput } from "./result.ts";

export const CONTAINER = "container";

export const DEADLINE = 600_000;

export const GRACE = 15_000;

export const CHECK = 5000;

export const SETTLE = 20_000;

const UNFINISHED_SETTLES = 2;

const TAIL = 40;

const LINE = 400;

const SHOWN_HEAD = 2000;

const SHOWN_TAIL = 6000;

export const PREVIEW_PORT = 5173;

const BOOTSTRAP_TIMEOUT = 120_000;

const POLL_INTERVAL = 350;

export const AUTO_INSTALL =
  "if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile || pnpm install; elif [ -f yarn.lock ]; then yarn install; elif [ -f package-lock.json ]; then npm ci || npm install; else npm install; fi";

const SKIP = "skip";

const Args = Schema.Struct({
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
  setup: Schema.optional(Schema.String),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const argsOf = Schema.decodeUnknownOption(Args);

export type Call = typeof Args.Type;

export const ServeArgs = Schema.Struct({ ...Args.fields, command: Schema.optional(Schema.String) });

const sameServe = Schema.toEquivalence(ServeArgs);

const serveArgsOf = Schema.decodeUnknownOption(ServeArgs);

export type ServeCall = typeof ServeArgs.Type;

type Wait = {
  readonly queueMs?: number | undefined;
  readonly wait?: number;
  readonly signal?: AbortSignal | undefined;
  readonly api?: Output;
};

const COMMAND = {
  command: { type: "string", description: "The shell command to run." },
  cwd: { type: "string", description: `Directory to run it in. Default ${ROOT}.` },
} as const;

const PARAMETERS = {
  type: "object",
  properties: COMMAND,
  required: ["command"],
  additionalProperties: false,
} as const;

const SETUP_PARAMETERS = {
  ...PARAMETERS,
  properties: {
    ...COMMAND,
    setup: {
      type: "string",
      enum: [SKIP],
      description: "skip runs the command without setting up the repository first.",
    },
  },
} as const;

const SERVE_PARAMETERS = {
  type: "object",
  properties: {
    ...COMMAND,
    command: {
      type: "string",
      description:
        "The shell command that starts the server. Leave it out to wait for one already started on the port.",
    },
    port: {
      type: "number",
      description: `The port the server listens on. Default ${PREVIEW_PORT}.`,
    },
    setup: {
      type: "string",
      description:
        "Optional setup command (e.g. pnpm install) run before starting the server if dependencies are missing or setup is requested. skip starts the server without setting anything up.",
    },
    env: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Optional non-secret environment variables for the dev server.",
    },
  },
  additionalProperties: false,
} as const;

export type Words = {
  readonly works: string;
  readonly kept: string;
  readonly back: string;
  readonly lost: string;
  readonly unreached: string;
};

const COPIED: Words = {
  works: `It works on a copy of ${ROOT}: the copy is pushed before the command and its changes come back when it ends, and file tools wait while it runs.`,
  kept: "Files the server writes stay in the container until the next container command pulls its changes back; to keep a file now, write it with a file tool.",
  back: "the files it changed came back",
  lost: "its changes could not all be pulled back; the container restarted, so files it changed may be missing from the Workspace",
  unreached: "The files did not reach the container",
};

export const SAVED: Words = {
  works: `It runs in ${ROOT}, the same files the file tools use. raiden saves the checkout when the command ends, and file tools wait while it runs.`,
  kept: "Files the server writes are saved when the next container command ends.",
  back: "the files it changed are saved",
  lost: "its changes could not be saved; the sandbox restarted from the last save, so files it changed are gone",
  unreached: "The sandbox did not start",
};

export type Stop = { readonly by: "deadline"; readonly ms: number } | { readonly by: "turn" };

export type RunEvent =
  | { readonly name: "stdout" | "stderr"; readonly value: string }
  | { readonly name: "exit"; readonly code: number; readonly stopped?: Stop | undefined };

export type Run = {
  readonly log?: string;
  readonly manifest?: () => Promise<string>;
  readonly id: string;
  readonly events: () => AsyncIterable<RunEvent>;
  readonly kill: () => Promise<void>;
};

export type RunOptions = {
  readonly id?: string;
  readonly cwd: string;
  readonly base?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
};

export type Runner = (command: string, options: RunOptions) => Promise<Run>;

export type Box = {
  readonly manifest?: () => Promise<string>;
  readonly exec: Runner;
  readonly kill: (exec: string, why?: Stop) => Promise<void>;
  readonly installed: (cwd: string) => Promise<boolean>;
  readonly push: () => Promise<number>;
  readonly pull: (signal: AbortSignal, exec?: string) => Promise<number>;
  readonly destroy: (exec?: string) => Promise<void>;
  readonly fetchPort: (port: number, request: Request) => Promise<Response>;
  readonly unsaved?: () => Option.Option<string>;
  readonly setup?: {
    readonly due: () => Promise<Option.Option<string>>;
    readonly exec: (id: string) => Promise<Run>;
  };
};

export type Observation = (code: number, run: Run, box: Box) => Promise<void>;

type Capture = () => Promise<Observation | undefined>;

export type ExecHost = {
  readonly observe?: (call: Call, exec: string) => Promise<Capture | undefined>;
  readonly writable: () => boolean;
  readonly take: (exec: string, command: string, wait?: Wait) => Promise<boolean>;
  readonly release: (exec: string, outcome: typeof ExecOutcome.Type) => void;
  readonly serve: <A>(start: () => Promise<A>, wait?: Wait) => Promise<Option.Option<A>>;
};

export type Server = {
  readonly port: number;
  readonly command: string;
  readonly state: "serving" | "stopped";
  readonly tail: ReadonlyArray<string>;
};

type Served = Server & {
  readonly call: ServeCall;
  readonly run: Run;
  readonly ended: Promise<number>;
};

type Start =
  | { readonly kind: "lost" }
  | { readonly kind: "bare" }
  | { readonly kind: "setup_failed"; readonly code: number; readonly tail: ReadonlyArray<string> }
  | { readonly kind: "started"; readonly run: Run };

type Live = {
  readonly started: number;
  readonly killed: Option.Option<number>;
  readonly claimed: boolean;
};

export type Output = {
  readonly output: (chunk: string) => void;
  readonly logged?: ((log: Option.Option<string>) => void) | undefined;
};

type Turn = {
  readonly capture?: Capture | undefined;
  readonly queueMs?: number | undefined;
  readonly exec: string;
  readonly command: string;
  readonly name: string;
  readonly api: Output;
  readonly signal: AbortSignal | undefined;
};

const directory = (cwd: string | undefined) =>
  cwd === undefined ? ROOT : cwd.startsWith("/") ? cwd : `${ROOT}/${cwd}`;

export const synced = async (progress: AsyncIterable<SyncProgress>, signal?: AbortSignal) => {
  let steps = 0;

  for await (const _ of progress) {
    steps += 1;

    if (signal?.aborted === true) {
      break;
    }
  }

  return steps;
};

export const runOf = (handle: WorkspaceRuntimeExecHandle<"utf8">) =>
  ({
    id: handle.id,
    events: () => handle.values(),
    kill: async () => handle.kill(),
  }) satisfies Run;

export const runnerOf = (workspace: Workspace, backend: string) => {
  const runner: Runner = async (command, options) => {
    const exec: RuntimeExecOptions & { encoding: "utf8" } = {
      backend,
      cwd: options.cwd,
      encoding: "utf8",
    };

    if (options.id !== undefined) {
      exec.id = options.id;
    }

    if (options.timeoutMs !== undefined) {
      exec.timeoutMs = options.timeoutMs;
    }

    const env: Record<string, string> = {};

    if (options.env !== undefined) {
      for (const [key, value] of Object.entries(options.env)) {
        env[key] = value;
      }
    }

    if (options.base !== undefined) {
      env.PREVIEW_BASE = options.base;
    }

    if (Object.keys(env).length > 0) {
      exec.env = env;
    }

    return runOf(await workspace.runtime.exec(command, exec));
  };

  return runner;
};

export const INSTALLED = "test ! -f package.json || test -d node_modules";

const span = (ms: number) => {
  const [count, unit] = ms < 60_000 ? [ms / 1000, "second"] : [ms / 60_000, "minute"];

  return `${count} ${unit}${count === 1 ? "" : "s"}`;
};

const stopNote = (stop: Stop) =>
  stop.by === "deadline"
    ? `[stopped after ${span(stop.ms)}: the command limit]`
    : "[stopped: the turn was stopped]";

type Exit = { readonly code: number; readonly stopped?: Stop | undefined };

export const drain = async (run: Run, api: Output) => {
  let exit: Exit = { code: -1 };

  for await (const event of run.events()) {
    if (event.name === "exit") {
      exit = event;
    } else {
      api.output(event.value);
    }
  }

  if (exit.stopped !== undefined) {
    api.output(`\n${stopNote(exit.stopped)}`);
  }

  return exit;
};

const failed = ({ code, stopped }: Exit) => code !== 0 || stopped !== undefined;

const SILENT: Output = { output: () => undefined };

export const boxOf = (workspace: Workspace, container: Pick<Box, "destroy" | "fetchPort">) => {
  const start = runnerOf(workspace, CONTAINER);

  const commands = new Map<string, { stopped: Promise<Stop | undefined> }>();

  const kill = async (exec: string, why?: Stop) => {
    const killing = workspace.runtime.killExec(exec, { backend: CONTAINER });

    const command = commands.get(exec);

    if (command !== undefined && why !== undefined) {
      const reached = killing.then(
        () => true,
        () => false,
      );

      const before = command.stopped;

      command.stopped = before.then(async (first) => first ?? ((await reached) ? why : undefined));
    }

    await killing;
  };

  const exec: Runner = async (command, { timeoutMs, ...options }) => {
    const run = await start(
      command,
      timeoutMs === undefined ? options : { ...options, timeoutMs: timeoutMs + CHECK },
    );

    const running = { stopped: Promise.resolve<Stop | undefined>(undefined) };

    commands.set(run.id, running);

    const limit =
      timeoutMs === undefined
        ? undefined
        : setTimeout(
            () => void kill(run.id, { by: "deadline", ms: timeoutMs }).catch(() => undefined),
            timeoutMs,
          );

    return {
      id: run.id,
      kill: async () => kill(run.id, { by: "turn" }),
      async *events() {
        try {
          for await (const event of run.events()) {
            if (event.name === "exit") {
              clearTimeout(limit);

              const stopped = await within(running.stopped, CHECK).catch(() => undefined);

              yield { ...event, stopped };
            } else {
              yield event;
            }
          }
        } finally {
          clearTimeout(limit);
          commands.delete(run.id);
        }
      },
    };
  };

  return {
    exec,
    kill,
    installed: async (cwd) =>
      (
        await drain(
          await runnerOf(workspace, CONTAINER)(INSTALLED, { cwd, timeoutMs: CHECK }),
          SILENT,
        )
      ).code === 0,
    push: async () => synced(workspace.push(CONTAINER)),
    pull: async (signal) => synced(workspace.pull(CONTAINER), signal),
    destroy: container.destroy,
    fetchPort: container.fetchPort,
  } satisfies Box;
};

export const readyOf = async (
  box: Pick<Box, "fetchPort">,
  port: number,
  ended: Promise<number>,
  { wait, signal }: { readonly wait: number; readonly signal: AbortSignal | undefined },
) => {
  const limits = [AbortSignal.timeout(wait), ...(signal === undefined ? [] : [signal])];

  const over = Promise.withResolvers<{ readonly kind: "starting" }>();

  for (const limit of limits) {
    limit.addEventListener("abort", () => over.resolve({ kind: "starting" }), { once: true });
  }

  const gone = ended.then((code) => ({ kind: "exited" as const, code }));

  while (!limits.some((limit) => limit.aborted)) {
    const probe = await Promise.race([
      gone,
      over.promise,
      box.fetchPort(port, new Request(`http://localhost${PREVIEW_BASE}`)).then(
        (response) => ({ kind: "answered" as const, status: response.status }),
        () => ({ kind: "refused" as const }),
      ),
    ]);

    if (probe.kind !== "refused") {
      return probe;
    }

    await Promise.race([
      gone,
      over.promise,
      new Promise((resolve) => {
        AbortSignal.timeout(POLL_INTERVAL).addEventListener("abort", resolve, { once: true });
      }),
    ]);
  }

  return { kind: "starting" as const };
};

const outputOf = (tail: ReadonlyArray<string>) =>
  tail.length > 0 ? `\nLast output:\n${tail.join("\n")}` : "";

const finish = (api: Output, exit: Exit) => {
  api.output(`\n[exit ${exit.code}]`);

  return { isError: failed(exit), details: { exit: exit.code, backend: CONTAINER } };
};

const failure = (api: Output, text: string, code: Option.Option<number>) => {
  api.output(`\n${text}`);

  return { isError: true, details: { exit: Option.getOrNull(code), backend: CONTAINER } };
};

type Reply = ReturnType<typeof fail> | ReturnType<typeof failure>;

const brief = (api: Output) => {
  let head = "";

  let tail = "";

  let length = 0;

  const logs: Array<Option.Option<string>> = [];

  const said = {
    output: (chunk: string) => {
      api.output(chunk);
      length += chunk.length;
      head += chunk.slice(0, SHOWN_HEAD - head.length);
      tail = (tail + chunk).slice(-SHOWN_TAIL);
    },
    logged: (log) => logs.push(log),
  } satisfies Output;

  const reply = (whole: Reply) => {
    const paths = Option.all(logs);

    if (
      "output" in whole ||
      length <= SHOWN_HEAD + SHOWN_TAIL ||
      Option.isNone(paths) ||
      paths.value.length === 0
    ) {
      return whole;
    }

    const ends = head.lastIndexOf("\n") + 1;

    const starts = tail.indexOf("\n") + 1;

    const first = ends > SHOWN_HEAD / 2 ? head.slice(0, ends) : head;

    const last = starts < SHOWN_TAIL / 2 ? tail.slice(starts) : tail;

    const left = length - first.length - last.length;

    const note = `[${left} characters left out. The full log is in ${paths.value.join(" and ")}: search or read it there instead of running the command again.]`;

    return {
      ...whole,
      output: textOutput(
        sanitizeOutput(
          `${first}${first.endsWith("\n") ? "" : "\n"}${note}\n${last}`,
        ).toWellFormed(),
      ),
    };
  };

  return { said, reply };
};

const watch = (run: Run, signal: AbortSignal | undefined) =>
  signal?.addEventListener("abort", () => void run.kill().catch(() => undefined), {
    once: true,
  });

export const settle = async (box: Box, exec: string, ms: number) => {
  await box.kill(exec).catch(() => undefined);

  const stop = new AbortController();

  const pull = box.pull(stop.signal, exec).then(
    () => true,
    () => false,
  );

  if (await within(pull, ms).catch(() => false)) {
    const outcome: typeof ExecOutcome.Type = "pulled";

    return outcome;
  }

  stop.abort();
  await box.destroy(exec);
  await within(pull, ms).catch(() => false);

  const outcome: typeof ExecOutcome.Type = "lost";

  return outcome;
};

export type Pushed = "pushed" | "busy" | "lost";

export const pushed = async (box: Pick<Box, "push" | "destroy">, ms: number) => {
  const landed = box.push().then(
    () => true,
    () => false,
  );

  if (await within(landed, ms).catch(() => false)) {
    const outcome: Pushed = "pushed";

    return outcome;
  }

  await box.destroy();

  const outcome: Pushed = "lost";

  return outcome;
};

export const serial = () => {
  let chain = Promise.resolve();

  return async <A>(work: () => Promise<A>) => {
    const run = chain.then(work, work);

    chain = run.then(
      () => undefined,
      () => undefined,
    );

    return run;
  };
};

export const lockHost = (log: {
  readonly state: () => State;
  readonly decide: (command: Command) => Decision;
  readonly append: (events: ReadonlyArray<Event>, exec: string) => void;
}) => {
  const chain = serial();

  const waiting = new Set<() => void>();

  const changed = () => {
    if (waiting.size === 0 || held(log.state()) === "exec") {
      return;
    }

    for (const resume of waiting) {
      resume();
    }
  };

  const admit = async <A>(
    command: Command,
    limits: Wait | undefined,
    claim: (decision: Decision) => Promise<Option.Option<A>>,
  ) => {
    let deadline: AbortSignal | undefined;
    const signal = limits?.signal;

    for (;;) {
      const result = await chain(async () => {
        if (signal?.aborted || deadline?.aborted) {
          return { done: Option.none<A>() };
        }

        const decision = log.decide(command);

        if (limits?.queueMs === undefined || !Decision.guards.wait(decision)) {
          return { done: await claim(decision) };
        }

        deadline ??= AbortSignal.timeout(limits.queueMs);
        const until = deadline;
        const next = Promise.withResolvers<void>();

        const resume = () => {
          waiting.delete(resume);
          signal?.removeEventListener("abort", resume);
          until.removeEventListener("abort", resume);
          next.resolve();
        };

        waiting.add(resume);
        signal?.addEventListener("abort", resume, { once: true });
        until.addEventListener("abort", resume, { once: true });

        return { retry: next.promise };
      });

      if ("done" in result) {
        return result.done;
      }

      await result.retry;
    }
  };

  const host: ExecHost = {
    writable: () => Decision.guards.go(log.decide(Command.cases.write.make({}))),
    take: async (exec, command, limits) =>
      Option.isSome(
        await admit(Command.cases.exec.make({ exec, command }), limits, async (decision) => {
          if (!Decision.guards.append(decision)) {
            return Option.none();
          }

          log.append(decision.events, exec);

          return Option.some(exec);
        }),
      ),
    release: (exec, outcome) => {
      const ended = Event.cases.exec_ended.make({ exec, outcome });

      if (fold(log.state(), ended) !== log.state()) {
        log.append([ended], exec);
        changed();
      }
    },
    serve: async (start, limits) =>
      admit(Command.cases.serve.make({ command: "" }), limits, async (decision) =>
        Decision.guards.go(decision) ? Option.some(await start()) : Option.none(),
      ),
  };

  const preview = async (box: Pick<Box, "push" | "destroy">, ms: number, running: () => boolean) =>
    chain(async () => {
      if (!Decision.guards.go(log.decide(Command.cases.preview.make({})))) {
        const busy: Pushed | "asleep" = "busy";

        return busy;
      }

      if (!running()) {
        const asleep: Pushed | "asleep" = "asleep";

        return asleep;
      }

      return pushed(box, ms);
    });

  const rest = async <A>(work: () => Promise<A>) =>
    chain(async () =>
      (held(log.state()) ?? "free") === "free" ? Option.some(await work()) : Option.none(),
    );

  return { host, preview, rest, changed };
};

export const tailOf = (lines: ReadonlyArray<string>, text: string) =>
  [
    ...lines,
    ...text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => (line.length > LINE ? `${line.slice(0, LINE)}…` : line)),
  ].slice(-TAIL);

const previewBlocked = (signal: AbortSignal | undefined) =>
  fail(
    signal?.aborted
      ? "Preview start canceled."
      : "The workspace is still busy. Start the preview again when it is free.",
  );

const EXPIRED = `it ran past its deadline of ${span(DEADLINE)} and its output never closed, so raiden stopped it, settled its changes and freed the workspace`;

export const createExecTools = (
  host: ExecHost,
  backend: Option.Option<{
    readonly description: string;
    readonly box: Box;
    readonly settle: number;
    readonly words?: Words;
    readonly previews?: boolean;
    readonly ready?: number;
    readonly done?: (setup: Setup) => void;
    readonly kept?: (call: ServeCall) => void;
  }>,
) => {
  const live = new Map<string, Live>();

  const served = new Map<number, Served>();

  const stopped = (port: number, run: Run) => {
    const server = served.get(port);

    if (server?.run === run) {
      served.set(port, { ...server, state: "stopped" });
    }
  };

  const keep = async (port: number, server: Run) => {
    const codes: Array<number> = [];

    for await (const event of server.events()) {
      const known = served.get(port);

      if (known?.run !== server) {
        return codes.at(-1) ?? -1;
      }

      if (event.name === "exit") {
        codes.push(event.code);
      } else {
        served.set(port, { ...known, tail: tailOf(known.tail, event.value) });
      }
    }

    stopped(port, server);

    return codes.at(-1) ?? -1;
  };

  const stopServer = async (port: number) => {
    const existing = served.get(port);

    if (existing === undefined) {
      return false;
    }

    served.set(port, { ...existing, state: "stopped" });
    await existing.run.kill().catch(() => undefined);

    return true;
  };

  const sandbox = (
    box: Box,
    ms: number,
    patience: number,
    words: Words,
    done: (setup: Setup) => void,
    kept: (call: ServeCall) => void,
  ) => {
    const destroy = async (exec?: string) => {
      for (const [port, server] of served) {
        stopped(port, server.run);
      }

      await box.destroy(exec);
    };

    const settled = { ...box, destroy };

    const rest = async (close: () => Promise<void>, unsaved: "keep" | "drop") => {
      await within(Promise.all(Array.from(served.keys(), stopServer)), ms).catch(() => undefined);

      const stop = new AbortController();

      const pull = box.pull(stop.signal).then(
        () => true,
        () => false,
      );

      const saved =
        (await within(pull, ms).catch(() => false)) &&
        Option.isNone(box.unsaved?.() ?? Option.none());

      stop.abort();

      if (!saved && unsaved === "keep") {
        return false;
      }

      await close();
      await destroy();

      return true;
    };

    const finalize = async (exec: string, record?: () => Promise<void>) => {
      const entry = live.get(exec);

      if (entry === undefined || entry.claimed) {
        return Option.none();
      }

      live.set(exec, { ...entry, claimed: true });

      const outcome = await settle(settled, exec, ms);

      try {
        if (
          record !== undefined &&
          outcome === "pulled" &&
          Option.isNone(entry.killed) &&
          Date.now() - entry.started < DEADLINE &&
          Option.isNone(box.unsaved?.() ?? Option.none())
        ) {
          await record();
        }
      } finally {
        host.release(exec, outcome);
      }

      return Option.some(outcome);
    };

    const turn = async (
      { exec, command, name, api, signal, queueMs, capture }: Turn,
      start: () => Promise<Run>,
      ended: (exit: Exit) => Reply,
    ) => {
      live.set(exec, { started: Date.now(), killed: Option.none(), claimed: false });

      if (!(await host.take(exec, command, { queueMs, signal }))) {
        live.delete(exec);

        return queueMs !== undefined
          ? previewBlocked(signal)
          : fail("Another command or a pull holds the workspace; try again when it ends.");
      }

      let log = Option.none<string>();

      try {
        const observe = await capture?.().catch(() => undefined);
        const started = await start();

        watch(started, signal);

        const exit = await drain(started, api);

        const { code } = exit;

        const record = async () => {
          if (!signal?.aborted && code >= 0) {
            await observe?.(code, started, box).catch(() => undefined);
          }
        };

        return Option.match(await finalize(exec, record), {
          onNone: () => failure(api, `${name} exited ${code}, but ${EXPIRED}.`, Option.some(code)),
          onSome: (outcome) => {
            if (outcome === "lost") {
              return failure(api, `${name} exited ${code}, but ${words.lost}.`, Option.some(code));
            }

            log = Option.fromUndefinedOr(started.log);

            const unsaved = box.unsaved?.() ?? Option.none();

            if (Option.isSome(unsaved)) {
              api.output(`\n[not saved: ${unsaved.value}]`);
            }

            return ended(exit);
          },
        });
      } catch (error) {
        const said = `${name} stopped early (${String(error)})`;

        return Option.match(await finalize(exec), {
          onNone: () => failure(api, `${said}; ${EXPIRED}.`, Option.none()),
          onSome: (outcome) =>
            failure(
              api,
              outcome === "pulled"
                ? `${said}; ${words.back}. It may have partly run.`
                : `${said} and ${words.lost}. It may have partly run.`,
              Option.none(),
            ),
        });
      } finally {
        live.delete(exec);
        api.logged?.(log);
      }
    };

    const setUp = async (
      prepare: NonNullable<Box["setup"]>,
      reason: string,
      exec: string,
      { api, signal, queueMs }: Pick<Turn, "api" | "signal" | "queueMs">,
      taken: () => void = () => undefined,
    ) => {
      const at = Date.now();

      let tail: ReadonlyArray<string> = [];

      let began = false;

      const told = {
        output: (chunk: string) => {
          tail = tailOf(tail, chunk);
          api.output(chunk);
        },
        logged: api.logged,
      } satisfies Output;

      let code: number | null = null;

      const reply = await turn(
        { exec, command: SETUP, name: "Setup", api: told, signal, queueMs },
        async () => {
          began = true;
          taken();

          return prepare.exec(exec);
        },
        (ended) => {
          const exit = ended.code;

          code = exit;

          const took = `${Math.round((Date.now() - at) / 1000)} s`;

          if (!failed(ended)) {
            api.output(`\n[setup finished in ${took}]\n`);

            return { isError: false, details: { exit, backend: CONTAINER } };
          }

          return failure(api, `Setup exited ${exit} after ${took}.`, Option.some(exit));
        },
      );

      if (began) {
        done({ at, ms: Date.now() - at, code, reason, tail });
      }

      return { reply, tail };
    };

    const prepared = async (exec: string, at: Pick<Turn, "api" | "signal" | "queueMs">) => {
      const due =
        box.setup === undefined
          ? Option.none<string>()
          : await box.setup.due().catch(() => Option.none<string>());

      if (box.setup === undefined || Option.isNone(due)) {
        return Option.none();
      }

      const ran = await setUp(box.setup, due.value, exec, at);

      if (!ran.reply.isError) {
        return Option.none();
      }

      at.api.output(
        ` The command did not run. Fix the cause and call again, or pass setup: "${SKIP}" to look into it.`,
      );

      return Option.some(ran);
    };

    const setup = async (taken: () => void, signal: AbortSignal) => {
      if (box.setup === undefined) {
        return fail("This session has no setup.");
      }

      const ran = await setUp(
        box.setup,
        "asked for",
        crypto.randomUUID(),
        { api: SILENT, signal },
        taken,
      );

      return ran.reply;
    };

    const ran = async (call: Call, exec: string, api: Output, signal: AbortSignal | undefined) => {
      const capture = await host.observe?.(call, exec);

      const stopped =
        call.setup === SKIP ? Option.none() : await prepared(`${exec}-setup`, { api, signal });

      return Option.isSome(stopped)
        ? stopped.value.reply
        : turn(
            { exec, capture, command: call.command, name: "The command", api, signal },
            async () =>
              box.exec(call.command, {
                id: exec,
                cwd: directory(call.cwd),
                timeoutMs: DEADLINE,
              }),
            (exit) => finish(api, exit),
          );
    };

    const run = async (
      call: Call,
      exec: string,
      api: Output,
      signal: AbortSignal | undefined,
      caller: "model" | "tools" = "tools",
    ) => {
      if (caller === "tools") {
        return ran(call, exec, api, signal);
      }

      const { said, reply } = brief(api);

      return reply(await ran(call, exec, said, signal));
    };

    const ready = async (server: Served, did: string, { wait = patience, signal }: Wait) => {
      const { port, run: process, ended } = server;

      const answer = await readyOf(box, port, ended, { wait, signal });

      const now = served.get(port);

      const last = outputOf(now?.run === process ? now.tail : []);

      const head = `${did} ${server.command} as ${process.id}; port ${port}`;

      const seen = `The user sees it in the Preview tab, on its own origin, served from ${PREVIEW_BASE}. ${words.kept}`;

      if (answer.kind === "answered") {
        kept(server.call);

        return { output: textOutput(`${head} answers ${answer.status}. ${seen}`) };
      }

      if (answer.kind === "starting") {
        return {
          output: textOutput(
            `${head} is starting, not ready: it has not answered yet. Call serve with only the port to wait for it again. ${seen}${last}`,
          ),
        };
      }

      return {
        output: textOutput(
          now?.run === process
            ? `${head} never answered: the server exited ${answer.code}. ${words.kept}${last}`
            : `${head} never answered: another start on the port replaced it.`,
        ),
      };
    };

    const startServer = async (call: ServeCall, limits: Wait) => {
      const open = portOf(String(call.port ?? PREVIEW_PORT));

      if (Option.isNone(open)) {
        return fail("Pick a port from 1024 to 65535 other than 8080.");
      }

      const port = open.value;

      const command = call.command?.trim() ?? "";

      const before = served.get(port);

      if (command === "") {
        if (before === undefined) {
          return fail(`raiden knows no server on port ${port}. Pass the command that starts it.`);
        }

        if (before.state === "stopped") {
          return fail(
            `${before.command} on port ${port} has stopped. Pass a command to start it.${outputOf(before.tail)}`,
          );
        }

        return ready(before, "Waited for", limits);
      }

      const setupCmd = call.setup?.trim() ?? "";

      const unready =
        setupCmd === SKIP
          ? Option.none()
          : await prepared(crypto.randomUUID(), {
              api: limits.api ?? SILENT,
              queueMs: limits.queueMs,
              signal: limits.signal,
            });

      if (Option.isSome(unready)) {
        return "output" in unready.value.reply
          ? unready.value.reply
          : fail(`Setup failed, so the server did not start.${outputOf(unready.value.tail)}`);
      }

      const cwd = directory(call.cwd);

      const env = { ...call.env, HOST: "0.0.0.0", PORT: String(port) };

      const started = await host.serve(async () => {
        if (before !== undefined) {
          served.delete(port);
          await before.run.kill().catch(() => undefined);
        }

        if ((await pushed(settled, ms)) === "lost") {
          const start: Start = { kind: "lost" };

          return start;
        }

        const missingDeps = !(await box.installed(cwd).catch(() => true));

        if (missingDeps && setupCmd === "") {
          const start: Start = { kind: "bare" };

          return start;
        }

        if (setupCmd !== "" && setupCmd !== SKIP && (setupCmd !== "auto" || missingDeps)) {
          let setupTail: ReadonlyArray<string> = [];

          const setupRun = await box.exec(setupCmd === "auto" ? AUTO_INSTALL : setupCmd, {
            cwd,
            env,
            timeoutMs: BOOTSTRAP_TIMEOUT,
          });

          const setupExit = await drain(setupRun, {
            output: (chunk) => {
              setupTail = tailOf(setupTail, chunk);
            },
          });

          if (failed(setupExit)) {
            const start: Start = { kind: "setup_failed", code: setupExit.code, tail: setupTail };

            return start;
          }
        }

        const start: Start = {
          kind: "started",
          run: await box.exec(command, { cwd, base: PREVIEW_BASE, env }),
        };

        return start;
      }, limits);

      if (Option.isNone(started)) {
        return limits.queueMs !== undefined
          ? previewBlocked(limits.signal)
          : fail("A command holds the workspace; start the server when it ends.");
      }

      if (started.value.kind === "lost") {
        return fail(`${words.unreached} in ${ms / 1000}s, so raiden restarted it. Serve again.`);
      }

      if (started.value.kind === "bare") {
        return fail(
          `${cwd} has a package.json but no node_modules. Packages installed in the container are lost when it restarts, and it has restarted since the last install. Run npm install there with the container tool (or pass setup: "auto"), then serve again.`,
        );
      }

      if (started.value.kind === "setup_failed") {
        const last =
          started.value.tail.length > 0 ? `\nSetup output:\n${started.value.tail.join("\n")}` : "";

        return fail(`Setup failed with exit ${started.value.code}.${last}`);
      }

      const server = started.value.run;

      const ended = keep(port, server).catch(() => {
        stopped(port, server);

        return -1;
      });

      const listed: Served = {
        port,
        command,
        state: "serving",
        tail: [],
        call: { ...call, command, port },
        run: server,
        ended,
      };

      served.set(port, listed);

      return ready(listed, before === undefined ? "Started" : "Restarted", limits);
    };

    const launches = serial();

    const serve = async (call: ServeCall, limits: Wait = {}) => {
      if (limits.queueMs === undefined || !call.command?.trim()) {
        return startServer(call, limits);
      }

      const port = call.port ?? PREVIEW_PORT;
      const previous = served.get(port);

      return launches(async () => {
        if (limits.signal?.aborted) {
          return previewBlocked(limits.signal);
        }

        const current = served.get(port);

        return current !== previous &&
          current?.state === "serving" &&
          sameServe(current.call, { ...call, command: call.command?.trim(), port })
          ? ready(current, "Waited for", limits)
          : startServer(call, limits);
      });
    };

    const deadline = async (exec: string, now: number) => {
      const entry = live.get(exec);

      if (entry === undefined) {
        return Option.none();
      }

      if (entry.claimed) {
        return Option.some(now + CHECK);
      }

      if (now < entry.started + DEADLINE) {
        return Option.some(entry.started + DEADLINE);
      }

      if (Option.isNone(entry.killed)) {
        live.set(exec, { ...entry, killed: Option.some(now) });
        await box.kill(exec, { by: "deadline", ms: DEADLINE }).catch(() => undefined);

        return Option.some(now + GRACE);
      }

      if (now < entry.killed.value + GRACE) {
        return Option.some(entry.killed.value + GRACE);
      }

      live.set(exec, { ...entry, claimed: true });

      return Option.none();
    };

    const expire = async (exec: string, unfinished: number) => {
      const lost: typeof ExecOutcome.Type = "lost";

      const outcome = unfinished < UNFINISHED_SETTLES ? await settle(settled, exec, ms) : lost;

      await destroy(exec);

      return outcome;
    };

    return { run, serve, setup, stopServer, deadline, expire, destroy, rest, push: box.push };
  };

  const container = Option.map(backend, (each) => ({
    description: each.description,
    previews: each.previews ?? true,
    words: each.words ?? COPIED,
    ...sandbox(
      each.box,
      each.settle,
      each.ready ?? BOOTSTRAP_TIMEOUT,
      each.words ?? COPIED,
      each.done ?? (() => undefined),
      each.kept ?? (() => undefined),
    ),
    sets: each.box.setup !== undefined,
  }));

  const tools = Option.match(container, {
    onNone: () => [],
    onSome: (each) => {
      const serving: ReadonlyArray<ToolRegistration> = [
        {
          name: "serve",
          description: `Start a dev server in the container and wait until it answers, up to two minutes. With only port, wait for one already started. ${each.sets ? "The repository's own setup (.agents/setup) runs first when it is due. " : ""}If package.json exists without node_modules (or setup is given), serve automatically runs dependency setup before starting the server. Serving again on a port stops the server already there. Each preview has its own origin and serves from the root, which is in $PREVIEW_BASE (with HOST=0.0.0.0 and PORT set), for Vite: npx vite --host 0.0.0.0 --port ${PREVIEW_PORT} --strictPort --base $PREVIEW_BASE. ${each.words.kept}`,
          parameters: SERVE_PARAMETERS,
          replay: "unsafe",
          executionMode: "sequential",
          execute: async (args, api, context) =>
            Option.match(serveArgsOf(args), {
              onNone: async () => fail("Pass a command, or only a port."),
              onSome: async (call) => each.serve(call, { signal: context.abortSignal, api }),
            }),
        },
      ];

      const registrations: ReadonlyArray<ToolRegistration> = [
        {
          name: "container",
          description: `${each.description} ${each.words.works} Use it for npm, node, tests and builds.`,
          parameters: each.sets ? SETUP_PARAMETERS : PARAMETERS,
          replay: "unsafe",
          executionMode: "sequential",
          outputLimits: { retain: "tail" },
          execute: async (args, api, context) =>
            Option.match(argsOf(args), {
              onNone: async () => fail("Pass a command."),
              onSome: async (call) =>
                each.run(call, api.callId, api, context.abortSignal, api.caller),
            }),
        },
        ...(each.previews ? serving : []),
      ];

      return registrations;
    },
  });

  return {
    tools,
    container,
    servers: () =>
      Array.from(served.values(), ({ port, command, state, tail }) => ({
        port,
        command,
        state,
        tail,
      })) satisfies ReadonlyArray<Server>,
  };
};
