import { Schema } from "effect";
import { IDLE_MS } from "../box/idle.ts";
import { API_HOST, GH_PLACEHOLDER, GIT_HOST } from "./root.ts";
import CLONE from "./sandbox/clone.sh?raw";
import COMMIT from "./sandbox/commit.sh?raw";
import FETCH from "./sandbox/fetch.sh?raw";
import FILES from "./sandbox/files.mjs?raw";
import KILL from "./sandbox/kill.sh?raw";
import PUSH from "./sandbox/push.sh?raw";
import RUN from "./sandbox/run.sh?raw";
import SAVE from "./sandbox/save.sh?raw";
import SETUP from "./sandbox/setup.sh?raw";
import WAKE from "./sandbox/wake.sh?raw";

const START_TIMEOUT_MS = 120_000;

const START_POLL_MS = 100;

export const SCRIPT_TIMEOUT_MS = 300_000;

const ENV = {
  HOME: "/root",
  GIT_TERMINAL_PROMPT: "0",
  GIT_LFS_SKIP_SMUDGE: "1",
  SSL_CERT_DIR: "/etc/ssl/certs:/etc/cloudflare/certs",
  GH_TOKEN: GH_PLACEHOLDER,
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
} as const;

export const SCRIPTS = {
  clone: FETCH + CLONE,
  commit: COMMIT,
  kill: KILL,
  push: PUSH,
  run: RUN,
  save: SAVE,
  setup: SETUP,
  wake: FETCH + WAKE,
} as const;

export type Script = keyof typeof SCRIPTS;

export type Process = {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exitCode: Promise<number>;
  readonly kill: () => void;
};

export type ProcessOptions = {
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: ReadableStream<Uint8Array>;
};

export type Sandbox = {
  readonly running: () => boolean;
  readonly start: () => Promise<void>;
  readonly exec: (argv: ReadonlyArray<string>, options?: ProcessOptions) => Promise<Process>;
  readonly destroy: () => Promise<void>;
  readonly fetchPort: (port: number, request: Request) => Promise<Response>;
};

const emptyStream = () =>
  new ReadableStream<Uint8Array>({
    start: (controller) => controller.close(),
  });

const bytesOf = (stream: ReadableStream | null) =>
  stream === null ? emptyStream() : stream.pipeThrough(new IdentityTransformStream());

const answering = async (container: Container, deadline: number) => {
  while (container.running && Date.now() < deadline) {
    try {
      const probe = await container.exec(["true"]);

      await probe.exitCode;

      return;
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
    }

    await new Promise<void>((resolve) => {
      setTimeout(resolve, START_POLL_MS);
    });
  }

  throw new Error("The sandbox did not start in time.");
};

export const containerSandbox = (container: Container, git: () => Fetcher) => {
  let starting: Promise<void> | undefined;

  let attached = false;

  const attach = async () => {
    if (!container.running) {
      const image = container.images["app"];

      if (image === undefined) {
        throw new Error('This deploy has no "app" image for the sandbox.');
      }

      attached = false;
      container.start({
        image,
        enableInternet: true,
        instance: "standard-2",
        entrypoint: ["sleep", "infinity"],
      });
    }

    if (!attached) {
      await container.setInactivityTimeout(IDLE_MS);
      await answering(container, Date.now() + START_TIMEOUT_MS);
      await container.interceptOutboundHttp(GIT_HOST, git());
      await container.interceptOutboundHttps(API_HOST, git());
      attached = true;
    }
  };

  return {
    running: () => container.running,
    start: async () => {
      if (starting === undefined) {
        const opening = attach().finally(() => {
          if (starting === opening) {
            starting = undefined;
          }
        });

        starting = opening;
      }

      await starting;
    },
    exec: async (argv, options = {}) => {
      const how: ContainerExecOptions = { cwd: "/", env: { ...ENV, ...options.env } };

      if (options.stdin !== undefined) {
        how.stdin = options.stdin;
      }

      const process = await container.exec([...argv], how);

      return {
        stdout: bytesOf(process.stdout),
        stderr: bytesOf(process.stderr),
        exitCode: process.exitCode,
        kill: () => process.kill(),
      };
    },
    destroy: async () => {
      starting = undefined;
      attached = false;
      await container.destroy().catch(() => undefined);
    },
    fetchPort: async (port, request) => container.getTcpPort(port).fetch(request),
  } satisfies Sandbox;
};

const missing = () =>
  Promise.reject(new Error("This deploy has no containers, so raiden cannot start a sandbox."));

export const NO_SANDBOX = {
  running: () => false,
  start: missing,
  exec: missing,
  destroy: async () => undefined,
  fetchPort: missing,
} satisfies Sandbox;

export class ScriptFailed extends Error {
  readonly exit: number;

  constructor(exit: number, said: string) {
    super(said);
    this.exit = exit;
  }
}

export const isScriptFailed = Schema.is(Schema.instanceOf(ScriptFailed));

export const bash = async (
  sandbox: Sandbox,
  script: Script,
  args: ReadonlyArray<string>,
  options?: ProcessOptions,
) => sandbox.exec(["bash", "-c", SCRIPTS[script], "raiden", ...args], options);

export const node = async (
  sandbox: Sandbox,
  args: ReadonlyArray<string>,
  options?: ProcessOptions,
) => sandbox.exec(["node", "--input-type=module", "-e", FILES, ...args], options);

export const bytesIn = async (stream: ReadableStream<Uint8Array>) =>
  new Uint8Array(await new Response(stream).arrayBuffer());

const textIn = async (stream: ReadableStream<Uint8Array>) => new Response(stream).text();

export const finished = async <A>(
  process: Process,
  read: (stdout: ReadableStream<Uint8Array>) => Promise<A>,
) => {
  const over = Promise.withResolvers<never>();

  const limit = setTimeout(() => {
    over.reject(new Error(`It did not finish in ${SCRIPT_TIMEOUT_MS / 1000}s.`));
  }, SCRIPT_TIMEOUT_MS);

  try {
    const [out, said, code] = await Promise.race([
      Promise.all([read(process.stdout), textIn(process.stderr), process.exitCode]),
      over.promise,
    ]);

    if (code !== 0) {
      throw new ScriptFailed(code, said.trim());
    }

    return out;
  } catch (error) {
    process.kill();

    throw error;
  } finally {
    clearTimeout(limit);
  }
};

export const said = async (
  sandbox: Sandbox,
  script: Script,
  args: ReadonlyArray<string>,
  options?: ProcessOptions,
) => {
  const out = await finished(await bash(sandbox, script, args, options), textIn);

  return out.trim();
};
