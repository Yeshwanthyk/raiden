import type {
  RuntimeExecOptions,
  SyncProgress,
  Workspace,
  WorkspaceRuntimeExecHandle,
} from "@cloudflare/computer";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { PREVIEW_BASE, portOf } from "./preview.ts";
import { fold, held } from "./fold.ts";
import { Command, Decision, Event } from "./state.ts";
import type { ExecOutcome, State } from "./state.ts";
import { ROOT } from "./root.ts";

export const CONTAINER = "container";

export const DEADLINE = 600_000;

export const GRACE = 15_000;

export const CHECK = 5000;

export const SETTLE = 20_000;

const UNFINISHED_SETTLES = 2;

const TAIL = 40;

const LINE = 400;

export const PREVIEW_PORT = 5173;

const BOOTSTRAP_TIMEOUT = 120_000;

const POLL_INTERVAL = 350;

export const AUTO_INSTALL =
  "if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile || pnpm install; elif [ -f yarn.lock ]; then yarn install; elif [ -f package-lock.json ]; then npm ci || npm install; else npm install; fi";

const Args = Schema.Struct({
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
  setup: Schema.optional(Schema.String),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const argsOf = Schema.decodeUnknownOption(Args);

export type Call = typeof Args.Type;

const ServeArgs = Schema.Struct({ ...Args.fields, command: Schema.optional(Schema.String) });

const serveArgsOf = Schema.decodeUnknownOption(ServeArgs);

export type ServeCall = typeof ServeArgs.Type;

type Wait = { readonly wait?: number; readonly signal?: AbortSignal | undefined };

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
        "Optional setup command (e.g. pnpm install) run before starting the server if dependencies are missing or setup is requested.",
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

export type RunEvent =
  | { readonly name: "stdout" | "stderr"; readonly value: string }
  | { readonly name: "exit"; readonly code: number };

export type Run = {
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
  readonly exec: Runner;
  readonly kill: (exec: string) => Promise<void>;
  readonly installed: (cwd: string) => Promise<boolean>;
  readonly push: () => Promise<number>;
  readonly pull: (signal: AbortSignal) => Promise<number>;
  readonly destroy: () => Promise<void>;
  readonly fetchPort: (port: number, request: Request) => Promise<Response>;
  readonly unsaved?: () => Option.Option<string>;
};

export type ExecHost = {
  readonly writable: () => boolean;
  readonly take: (exec: string, command: string) => Promise<boolean>;
  readonly release: (exec: string, outcome: typeof ExecOutcome.Type) => void;
  readonly serve: <A>(start: () => Promise<A>) => Promise<Option.Option<A>>;
};

export type Server = {
  readonly port: number;
  readonly command: string;
  readonly state: "serving" | "stopped";
  readonly tail: ReadonlyArray<string>;
};

type Served = Server & { readonly run: Run; readonly ended: Promise<number> };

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

export type Output = { readonly output: (chunk: string) => void };

const say = (text: string) => [{ type: "text" as const, text }];

const refusal = (text: string) => ({ output: say(text), isError: true });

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

const drain = async (run: Run, api: Output) => {
  const codes: Array<number> = [];

  for await (const event of run.events()) {
    if (event.name === "exit") {
      codes.push(event.code);
    } else {
      api.output(event.value);
    }
  }

  return codes.at(-1) ?? -1;
};

const SILENT: Output = { output: () => undefined };

export const boxOf = (workspace: Workspace, container: Pick<Box, "destroy" | "fetchPort">) =>
  ({
    exec: runnerOf(workspace, CONTAINER),
    kill: async (exec) => workspace.runtime.killExec(exec, { backend: CONTAINER }),
    installed: async (cwd) =>
      (await drain(
        await runnerOf(workspace, CONTAINER)(INSTALLED, { cwd, timeoutMs: CHECK }),
        SILENT,
      )) === 0,
    push: async () => synced(workspace.push(CONTAINER)),
    pull: async (signal) => synced(workspace.pull(CONTAINER), signal),
    destroy: container.destroy,
    fetchPort: container.fetchPort,
  }) satisfies Box;

const readyOf = async (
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

const finish = (api: Output, code: number) => {
  api.output(`\n[exit ${code}]`);

  return { isError: code !== 0, details: { exit: code, backend: CONTAINER } };
};

const failure = (api: Output, text: string, code: Option.Option<number>) => {
  api.output(`\n${text}`);

  return { isError: true, details: { exit: Option.getOrNull(code), backend: CONTAINER } };
};

const watch = (run: Run, signal: AbortSignal | undefined) =>
  signal?.addEventListener("abort", () => void run.kill().catch(() => undefined), {
    once: true,
  });

const within = async <A>(work: Promise<A>, ms: number) => {
  const late = Promise.withResolvers<never>();

  const limit = setTimeout(() => late.reject(new Error("timed out")), ms);

  try {
    return await Promise.race([work, late.promise]);
  } finally {
    clearTimeout(limit);
  }
};

export const settle = async (box: Box, exec: string, ms: number) => {
  await box.kill(exec).catch(() => undefined);

  const stop = new AbortController();

  const pull = box.pull(stop.signal).then(
    () => true,
    () => false,
  );

  if (await within(pull, ms).catch(() => false)) {
    const outcome: typeof ExecOutcome.Type = "pulled";

    return outcome;
  }

  stop.abort();
  await box.destroy();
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

  const host: ExecHost = {
    writable: () => Decision.guards.go(log.decide(Command.cases.write.make({}))),
    take: async (exec, command) =>
      chain(async () => {
        const decision = log.decide(Command.cases.exec.make({ exec, command }));

        if (!Decision.guards.append(decision)) {
          return false;
        }

        log.append(decision.events, exec);

        return true;
      }),
    release: (exec, outcome) => {
      const ended = Event.cases.exec_ended.make({ exec, outcome });

      if (fold(log.state(), ended) !== log.state()) {
        log.append([ended], exec);
      }
    },
    serve: async (start) =>
      chain(async () =>
        Decision.guards.go(log.decide(Command.cases.serve.make({ command: "" })))
          ? Option.some(await start())
          : Option.none(),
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

  return { host, preview, rest };
};

export const tailOf = (lines: ReadonlyArray<string>, text: string) =>
  [
    ...lines,
    ...text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => (line.length > LINE ? `${line.slice(0, LINE)}…` : line)),
  ].slice(-TAIL);

const EXPIRED =
  "it ran past its deadline and its output never closed, so raiden stopped it, settled its changes and freed the workspace";

export const createExecTools = (
  host: ExecHost,
  backend: Option.Option<{
    readonly description: string;
    readonly box: Box;
    readonly settle: number;
    readonly words?: Words;
    readonly previews?: boolean;
    readonly ready?: number;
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

  const sandbox = (box: Box, ms: number, patience: number, words: Words) => {
    const destroy = async () => {
      for (const [port, server] of served) {
        stopped(port, server.run);
      }

      await box.destroy();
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

    const finalize = async (exec: string) => {
      const entry = live.get(exec);

      if (entry === undefined || entry.claimed) {
        return Option.none();
      }

      live.set(exec, { ...entry, claimed: true });

      const outcome = await settle(settled, exec, ms);

      host.release(exec, outcome);

      return Option.some(outcome);
    };

    const run = async (call: Call, exec: string, api: Output, signal: AbortSignal | undefined) => {
      live.set(exec, { started: Date.now(), killed: Option.none(), claimed: false });

      if (!(await host.take(exec, call.command))) {
        live.delete(exec);

        return refusal("Another command or a ship holds the workspace; try again when it ends.");
      }

      try {
        const started = await box.exec(call.command, {
          id: exec,
          cwd: directory(call.cwd),
          timeoutMs: DEADLINE,
        });

        watch(started, signal);

        const code = await drain(started, api);

        return Option.match(await finalize(exec), {
          onNone: () =>
            failure(api, `The command exited ${code}, but ${EXPIRED}.`, Option.some(code)),
          onSome: (outcome) => {
            if (outcome === "lost") {
              return failure(
                api,
                `The command exited ${code}, but ${words.lost}.`,
                Option.some(code),
              );
            }

            const unsaved = box.unsaved?.() ?? Option.none();

            if (Option.isSome(unsaved)) {
              api.output(`\n[not saved: ${unsaved.value}]`);
            }

            return finish(api, code);
          },
        });
      } catch (error) {
        const said = `The command stopped early (${String(error)})`;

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
      }
    };

    const ready = async (server: Served, did: string, { wait = patience, signal }: Wait) => {
      const { port, run: process, ended } = server;

      const answer = await readyOf(box, port, ended, { wait, signal });

      const now = served.get(port);

      const last = outputOf(now?.run === process ? now.tail : []);

      const head = `${did} ${server.command} as ${process.id}; port ${port}`;

      const seen = `The user sees it in the Preview tab, on its own origin, served from ${PREVIEW_BASE}. ${words.kept}`;

      if (answer.kind === "answered") {
        return { output: say(`${head} answers ${answer.status}. ${seen}`) };
      }

      if (answer.kind === "starting") {
        return {
          output: say(
            `${head} is starting, not ready: it has not answered yet. Call serve with only the port to wait for it again. ${seen}${last}`,
          ),
        };
      }

      return {
        output: say(
          now?.run === process
            ? `${head} never answered: the server exited ${answer.code}. ${words.kept}${last}`
            : `${head} never answered: another start on the port replaced it.`,
        ),
      };
    };

    const serve = async (call: ServeCall, limits: Wait = {}) => {
      const open = portOf(String(call.port ?? PREVIEW_PORT));

      if (Option.isNone(open)) {
        return refusal("Pick a port from 1024 to 65535 other than 8080.");
      }

      const port = open.value;

      const command = call.command?.trim() ?? "";

      const before = served.get(port);

      if (command === "") {
        if (before === undefined) {
          return refusal(
            `raiden knows no server on port ${port}. Pass the command that starts it.`,
          );
        }

        if (before.state === "stopped") {
          return refusal(
            `${before.command} on port ${port} has stopped. Pass a command to start it.${outputOf(before.tail)}`,
          );
        }

        return ready(before, "Waited for", limits);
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

        const setupCmd = call.setup?.trim() ?? "";

        if (missingDeps && setupCmd === "") {
          const start: Start = { kind: "bare" };

          return start;
        }

        if (setupCmd !== "" && (setupCmd !== "auto" || missingDeps)) {
          let setupTail: ReadonlyArray<string> = [];

          const setupRun = await box.exec(setupCmd === "auto" ? AUTO_INSTALL : setupCmd, {
            cwd,
            env,
            timeoutMs: BOOTSTRAP_TIMEOUT,
          });

          const setupCode = await drain(setupRun, {
            output: (chunk) => {
              setupTail = tailOf(setupTail, chunk);
            },
          });

          if (setupCode !== 0) {
            const start: Start = { kind: "setup_failed", code: setupCode, tail: setupTail };

            return start;
          }
        }

        const start: Start = {
          kind: "started",
          run: await box.exec(command, { cwd, base: PREVIEW_BASE, env }),
        };

        return start;
      });

      if (Option.isNone(started)) {
        return refusal("A command holds the workspace; start the server when it ends.");
      }

      if (started.value.kind === "lost") {
        return refusal(`${words.unreached} in ${ms / 1000}s, so raiden restarted it. Serve again.`);
      }

      if (started.value.kind === "bare") {
        return refusal(
          `${cwd} has a package.json but no node_modules. Packages installed in the container are lost when it restarts, and it has restarted since the last install. Run npm install there with the container tool (or pass setup: "auto"), then serve again.`,
        );
      }

      if (started.value.kind === "setup_failed") {
        const last =
          started.value.tail.length > 0 ? `\nSetup output:\n${started.value.tail.join("\n")}` : "";

        return refusal(`Setup failed with exit ${started.value.code}.${last}`);
      }

      const server = started.value.run;

      const ended = keep(port, server).catch(() => {
        stopped(port, server);

        return -1;
      });

      const listed: Served = { port, command, state: "serving", tail: [], run: server, ended };

      served.set(port, listed);

      return ready(listed, before === undefined ? "Started" : "Restarted", limits);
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
        await box.kill(exec).catch(() => undefined);
        live.set(exec, { ...entry, killed: Option.some(now) });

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

      await destroy();

      return outcome;
    };

    return { run, serve, stopServer, deadline, expire, destroy, rest, push: box.push };
  };

  const container = Option.map(backend, (each) => ({
    description: each.description,
    previews: each.previews ?? true,
    words: each.words ?? COPIED,
    ...sandbox(each.box, each.settle, each.ready ?? BOOTSTRAP_TIMEOUT, each.words ?? COPIED),
  }));

  const tools = Option.match(container, {
    onNone: () => [],
    onSome: (each) => {
      const serving: ReadonlyArray<ToolRegistration> = [
        {
          name: "serve",
          description: `Start a dev server in the container and wait until it answers, up to two minutes. With only port, wait for one already started. If package.json exists without node_modules (or setup is given), serve automatically runs dependency setup before starting the server. Serving again on a port stops the server already there. Each preview has its own origin and serves from the root, which is in $PREVIEW_BASE (with HOST=0.0.0.0 and PORT set), for Vite: npx vite --host 0.0.0.0 --port ${PREVIEW_PORT} --strictPort --base $PREVIEW_BASE. ${each.words.kept}`,
          parameters: SERVE_PARAMETERS,
          replay: "unsafe",
          executionMode: "sequential",
          execute: async (args, _api, context) =>
            Option.match(serveArgsOf(args), {
              onNone: async () => refusal("Pass a command, or only a port."),
              onSome: async (call) => each.serve(call, { signal: context.abortSignal }),
            }),
        },
      ];

      const registrations: ReadonlyArray<ToolRegistration> = [
        {
          name: "container",
          description: `${each.description} ${each.words.works} Use it for npm, node, tests and builds.`,
          parameters: PARAMETERS,
          replay: "unsafe",
          executionMode: "sequential",
          outputLimits: { retain: "tail" },
          execute: async (args, api, context) =>
            Option.match(argsOf(args), {
              onNone: async () => refusal("Pass a command."),
              onSome: async (call) => each.run(call, api.callId, api, context.abortSignal),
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
