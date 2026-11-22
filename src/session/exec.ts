import type { SyncProgress, Workspace, WorkspaceRuntimeExecHandle } from "@cloudflare/computer";
import type { ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";
import { portOf, previewBase } from "./preview.ts";
import type { ExecOutcome } from "./state.ts";
import { ROOT } from "./workspace.ts";

export const SHELL = "worker-shell";

export const CONTAINER = "container";

export const DEADLINE = 600_000;

const SETTLE = 20_000;

export const PREVIEW_PORT = 5173;

const Args = Schema.Struct({
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  port: Schema.optional(Schema.Number),
});

const argsOf = Schema.decodeUnknownOption(Args);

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
  ...PARAMETERS,
  properties: {
    ...COMMAND,
    port: {
      type: "number",
      description: `The port the server listens on. Default ${PREVIEW_PORT}.`,
    },
  },
} as const;

const KEPT =
  "Files the server writes stay in the container until the next container command pulls its changes back; to keep a file now, write it with a file tool.";

export type ExecHost = {
  readonly session: string;
  readonly writable: () => boolean;
  readonly take: (exec: string, command: string) => boolean;
  readonly release: (exec: string, outcome: typeof ExecOutcome.Type) => void;
  readonly serving: () => boolean;
  readonly restart: () => Promise<void>;
};

type Output = Pick<ToolExecutionApi, "output">;

const say = (text: string) => [{ type: "text" as const, text }];

const refusal = (text: string) => ({ output: say(text), isError: true });

const directory = (cwd: string | undefined) =>
  cwd === undefined ? ROOT : cwd.startsWith("/") ? cwd : `${ROOT}/${cwd}`;

export const synced = async (progress: AsyncIterable<SyncProgress>) => {
  let steps = 0;

  for await (const _ of progress) {
    steps += 1;
  }

  return steps;
};

const drain = async (handle: WorkspaceRuntimeExecHandle<"utf8">, api: Output) => {
  const codes: Array<number> = [];

  for await (const event of handle.values()) {
    if (event.name === "exit") {
      codes.push(event.code);
    } else {
      api.output(event.value);
    }
  }

  return codes.at(-1) ?? -1;
};

const finish = (api: Output, code: number, backend: string) => {
  api.output(`\n[exit ${code}]`);

  return { isError: code !== 0, details: { exit: code, backend } };
};

const watch = (handle: WorkspaceRuntimeExecHandle<"utf8">, signal: AbortSignal | undefined) =>
  signal?.addEventListener("abort", () => void handle.kill().catch(() => undefined), {
    once: true,
  });

const within = async <A>(work: Promise<A>, ms: number) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => {
      AbortSignal.timeout(ms).addEventListener("abort", () => reject(new Error("timed out")));
    }),
  ]);

export const settle = async (workspace: Workspace, exec: string) => {
  await workspace.runtime.killExec(exec, { backend: CONTAINER }).catch(() => undefined);

  const outcome: typeof ExecOutcome.Type = await within(
    synced(workspace.pull(CONTAINER)),
    SETTLE,
  ).then(
    () => "pulled",
    () => "lost",
  );

  return outcome;
};

const finalize = async (workspace: Workspace, host: ExecHost, exec: string) => {
  const outcome = await settle(workspace, exec);

  if (outcome === "lost") {
    await host.restart();
  }

  host.release(exec, outcome);

  return outcome;
};

const shellTool = (workspace: Workspace, description: string, host: ExecHost) => {
  const registration: ToolRegistration = {
    name: "shell",
    description: `${description} It runs on ${ROOT} itself, so its changes land at once.`,
    parameters: PARAMETERS,
    replay: "unsafe",
    outputLimits: { retain: "tail" },
    execute: async (args, api, context) => {
      const call = argsOf(args);

      if (Option.isNone(call)) {
        return refusal("Pass a command.");
      }

      if (!host.writable()) {
        return refusal("The workspace is locked; run this when the current command or ship ends.");
      }

      const handle = await workspace.runtime.exec(call.value.command, {
        backend: SHELL,
        cwd: directory(call.value.cwd),
        encoding: "utf8",
        timeoutMs: DEADLINE,
      });

      watch(handle, context.abortSignal);

      return finish(api, await drain(handle, api), SHELL);
    },
  };

  return registration;
};

const containerTool = (
  workspace: Workspace,
  description: string,
  host: ExecHost,
  running: Map<string, number>,
) => {
  const registration: ToolRegistration = {
    name: "container",
    description: `${description} It works on a copy of ${ROOT}: the copy is pushed before the command and its changes come back when it ends, and file tools wait while it runs. Use it for npm, node, tests and builds.`,
    parameters: PARAMETERS,
    replay: "unsafe",
    executionMode: "sequential",
    outputLimits: { retain: "tail" },
    execute: async (args, api, context) => {
      const call = argsOf(args);

      if (Option.isNone(call)) {
        return refusal("Pass a command.");
      }

      const exec = api.callId;

      if (!host.take(exec, call.value.command)) {
        return refusal("Another command or a ship holds the workspace; try again when it ends.");
      }

      running.set(exec, Date.now());

      try {
        const handle = await workspace.runtime.exec(call.value.command, {
          id: exec,
          backend: CONTAINER,
          cwd: directory(call.value.cwd),
          encoding: "utf8",
          timeoutMs: DEADLINE,
        });

        watch(handle, context.abortSignal);

        const code = await drain(handle, api);

        return (await finalize(workspace, host, exec)) === "pulled"
          ? finish(api, code, CONTAINER)
          : refusal(
              `The command exited ${code}, but its changes could not all be pulled back; the container restarted, so files it changed may be missing from the Workspace.`,
            );
      } catch (error) {
        const outcome = await finalize(workspace, host, exec);

        return refusal(
          outcome === "pulled"
            ? `The command stopped early (${String(error)}); the files it changed came back. It may have partly run.`
            : `The command stopped early (${String(error)}) and its changes could not all be pulled back; the container restarted, so files it changed may be missing. It may have partly run.`,
        );
      } finally {
        running.delete(exec);
      }
    },
  };

  return registration;
};

const serveTool = (
  workspace: Workspace,
  host: ExecHost,
  fetchPort: (port: number, request: Request) => Promise<Response>,
) => {
  const registration: ToolRegistration = {
    name: "serve",
    description: `Start a long-running dev server in the container, after npm install has run there with the container tool. It returns once started and never reports output; run any command that finishes, such as curl, with the container tool. The preview path is in $PREVIEW_BASE, so pass it as the base, for Vite: npx vite --host 0.0.0.0 --port ${PREVIEW_PORT} --strictPort --base $PREVIEW_BASE. ${KEPT}`,
    parameters: SERVE_PARAMETERS,
    replay: "unsafe",
    executionMode: "sequential",
    execute: async (args) => {
      const call = argsOf(args);

      if (Option.isNone(call)) {
        return refusal("Pass a command.");
      }

      if (!host.serving()) {
        return refusal("A command holds the workspace; start the server when it ends.");
      }

      const open = portOf(String(call.value.port ?? PREVIEW_PORT));

      if (Option.isNone(open)) {
        return refusal("Pick a port from 1024 to 65535 other than 8080.");
      }

      const port = open.value;

      const base = previewBase(host.session, port);

      await synced(workspace.push(CONTAINER));

      const handle = await workspace.runtime.exec(call.value.command, {
        backend: CONTAINER,
        cwd: directory(call.value.cwd),
        encoding: "utf8",
        env: { PREVIEW_BASE: base },
      });

      const answer = await within(fetchPort(port, new Request(`http://localhost${base}`)), SETTLE)
        .then((response) => `answers ${response.status}`)
        .catch(() => "does not answer yet");

      return {
        output: say(
          `Started ${call.value.command} as ${handle.id}; port ${port} ${answer}. The user sees it in the Preview tab at ${base}. ${KEPT}`,
        ),
      };
    },
  };

  return registration;
};

type Backend = { readonly description: string };

export const createExecTools = (
  workspace: Workspace,
  host: ExecHost,
  backends: {
    readonly shell: Backend;
    readonly container: Option.Option<{
      readonly backend: Backend;
      readonly fetchPort: (port: number, request: Request) => Promise<Response>;
    }>;
  },
) => {
  const running = new Map<string, number>();

  const shell = shellTool(workspace, backends.shell.description, host);

  const tools = Option.match(backends.container, {
    onNone: () => [shell],
    onSome: (container) => [
      shell,
      containerTool(workspace, container.backend.description, host, running),
      serveTool(workspace, host, container.fetchPort),
    ],
  });

  return { tools, running };
};
