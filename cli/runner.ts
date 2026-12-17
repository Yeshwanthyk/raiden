import { localServers } from "./mcp.ts";
import { execFile, spawnSync } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { arch, homedir, hostname, platform } from "node:os";
import { dirname, join } from "node:path";
import { NodeSocket } from "@effect/platform-node";
import { Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Socket } from "effect/socket";
import {
  HEARTBEAT_MS,
  OUTDATED,
  Paired,
  PING,
  PROTOCOL,
  REPLACED,
  REVOKED,
  RunnerName,
  Up,
} from "../src/runner/contract.ts";
import { failure } from "./client.ts";
import { address, bold, dim, green, output, say } from "./common.ts";
import { configPath } from "./config.ts";
import { openJobs } from "./jobs.ts";

const VERSION = "0.0.0";

const TOOLS = ["node", "npm", "pnpm", "bun", "python3", "go", "cargo", "git", "docker"];

const FIRST_DELAY_MS = 1000;

const MOST_DELAY_MS = 60_000;

const Saved = Schema.Struct({
  url: Schema.String.check(Schema.isPattern(/^https?:\/\/[^/\s]+$/u)),
  name: RunnerName,
  token: Paired.fields.token,
});

type Saved = typeof Saved.Type;

const savedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Saved));

const pairedOf = Schema.decodeUnknownOption(Schema.fromJsonString(Paired));

const nameOf = Schema.decodeUnknownOption(RunnerName);

const textOf = Schema.decodeUnknownOption(Schema.String);

export const runnersDir = () => join(dirname(configPath), "runners");

export const stateDir = () =>
  process.env["RAIDEN_RUNNER_HOME"] ??
  join(process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state"), "raiden", "runner");

export const defaultName = () =>
  hostname()
    .toLowerCase()
    .split(".")[0]
    ?.replaceAll(/[^a-z0-9-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 32) ?? "runner";

export const writeSecret = async (file: string, text: string) => {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });

  const next = `${file}.${process.pid}`;

  await rm(next, { force: true });
  await writeFile(next, text, { mode: 0o600, flag: "wx" });
  await chmod(next, 0o600);
  await rename(next, file);
};

export const readSaved = async (file: string) => {
  const mode = await stat(file).then(
    (found) => found.mode,
    () => undefined,
  );

  if (mode === undefined) {
    return { kind: "missing" as const };
  }

  if ((mode & 0o077) !== 0) {
    return { kind: "open" as const, mode: mode & 0o777 };
  }

  return Option.match(savedOf(await readFile(file, "utf8")), {
    onNone: () => ({ kind: "invalid" as const }),
    onSome: (saved) => ({ kind: "saved" as const, saved }),
  });
};

const accessHeaders = async (url: string) =>
  new Promise<Readonly<Record<string, string>>>((resolve) => {
    execFile(
      "cloudflared",
      ["access", "token", `-app=${url}`],
      { timeout: 15_000 },
      (error, stdout) => {
        const token = stdout.trim();

        resolve(error === null && token !== "" ? { "cf-access-token": token } : {});
      },
    );
  });

const probe = (tool: string) =>
  spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { stdio: "ignore" }).status === 0;

export const helloOf = () =>
  Up.cases.hello.make({
    protocol: PROTOCOL,
    version: VERSION,
    os: platform(),
    arch: arch(),
    tools: TOOLS.filter(probe),
  });

type Make = Socket.WebSocketConstructor["Service"];

type Ended =
  | { readonly kind: "closed"; readonly opened: boolean; readonly code: number }
  | { readonly kind: "unauthorized" };

const socketUrl = (saved: Saved) => {
  const url = new URL(`/api/runner/${encodeURIComponent(saved.name)}`, saved.url);

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url.toString();
};

export const connectOnce = async (
  saved: Saved,
  make: Make,
  root: string,
  log: (line: string) => void,
) => {
  const access = await accessHeaders(saved.url);

  const headers = { ...access, Authorization: `Bearer ${saved.token}` };

  const check = await fetch(new URL(`/api/runner/${encodeURIComponent(saved.name)}`, saved.url), {
    headers,
  }).catch(() => undefined);

  if (check?.status === 401) {
    const ended: Ended = { kind: "unauthorized" };

    return ended;
  }

  return new Promise<Ended>((resolve) => {
    const socket = make(socketUrl(saved), { headers });

    let opened = false;

    const send = (frame: Up) => {
      if (socket.readyState === 1) {
        socket.send(JSON.stringify(frame));
      }
    };

    const jobs = openJobs(root, { send });

    const mcp = localServers(process.env.RAIDEN_RUNNER_MCP, (text) => {
      if (socket.readyState === 1) {
        socket.send(text);
      }
    });

    const beat = setInterval(() => {
      if (socket.readyState === 1) {
        socket.send(PING);
      }
    }, HEARTBEAT_MS);

    socket.addEventListener("open", () => {
      opened = true;
      send(helloOf());
      log(`${green("✓")} ${bold(saved.name)} is online at ${saved.url}`);
    });

    socket.addEventListener("message", (event) => {
      Option.map(textOf(event.data), (text) => {
        if (!mcp.receive(text)) {
          jobs.receive(text);
        }
      });
    });

    socket.addEventListener("close", (event) => {
      clearInterval(beat);
      jobs.close();
      mcp.close();
      resolve({ kind: "closed", opened, code: event.code ?? 1006 });
    });
  });
};

const pause = async (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export const serve = async (saved: Saved, make: Make, log: (line: string) => void) => {
  let delay = FIRST_DELAY_MS;

  for (;;) {
    const ended = await connectOnce(saved, make, stateDir(), log);

    if (ended.kind === "unauthorized" || ended.code === REVOKED) {
      return "revoked" as const;
    }

    if (ended.code === REPLACED) {
      return "replaced" as const;
    }

    if (ended.code === OUTDATED) {
      return "outdated" as const;
    }

    delay = ended.opened ? FIRST_DELAY_MS : Math.min(delay * 2, MOST_DELAY_MS);
    log(dim(`  disconnected (${ended.code}); retrying in ${delay / 1000}s`));
    await pause(delay);
  }
};

const fileOf = (name: string) => join(runnersDir(), `${name}.json`);

const pick = async (name: Option.Option<string>) => {
  if (Option.isSome(name)) {
    return name.value;
  }

  const files = await readdir(runnersDir()).catch(() => []);

  const names = files.filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5));

  return names.length === 1 ? names[0] : undefined;
};

const pair = Command.make(
  "pair",
  {
    code: Argument.String("code"),
    url: Flag.String("url").pipe(Flag.optional),
    name: Flag.String("name").pipe(Flag.optional),
  },
  ({ code, url, name }) =>
    Effect.gen(function* () {
      const base = Option.isSome(url) ? url.value.replace(/\/+$/u, "") : yield* address;

      const chosen = Option.getOrElse(name, defaultName);

      if (Option.isNone(nameOf(chosen))) {
        return yield* failure(
          "usage",
          `${chosen} is not a runner name`,
          "Use lowercase letters, digits and dashes, up to 32: --name slumbers",
          2,
        );
      }

      const paired = yield* Effect.tryPromise({
        try: async () => {
          const response = await fetch(new URL("/api/runners/pair", base), {
            method: "POST",
            headers: { ...(await accessHeaders(base)), "content-type": "application/json" },
            body: JSON.stringify({ code, name: chosen }),
          });

          return { status: response.status, body: await response.text() };
        },
        catch: () => failure("request_failed", `${base} did not answer`, "Check --url", 1),
      });

      const answer = pairedOf(paired.body);

      if (Option.isNone(answer)) {
        return yield* failure(
          "pair_refused",
          `Pairing failed (${paired.status}): ${paired.body.slice(0, 200)}`,
          "Make a new code in raiden's Settings, Runners, Pair runner",
          1,
        );
      }

      const file = fileOf(answer.value.name);

      yield* Effect.tryPromise({
        try: async () =>
          writeSecret(
            file,
            `${JSON.stringify({ url: base, name: answer.value.name, token: answer.value.token })}\n`,
          ),
        catch: () => failure("setup", `Could not write ${file}`, `Check ${dirname(file)}`, 3),
      });

      return yield* output(
        { name: answer.value.name, url: base, file },
        `${green("✓")} Paired ${bold(answer.value.name)} with ${base}\n  ${dim(`token in ${file} (0600)`)}\n  ${dim(`start it: raiden runner start --name ${answer.value.name}`)}`,
      );
    }),
);

const start = Command.make("start", { name: Flag.String("name").pipe(Flag.optional) }, ({ name }) =>
  Effect.gen(function* () {
    const chosen = yield* Effect.promise(async () => pick(name));

    if (chosen === undefined) {
      return yield* failure(
        "setup",
        "No paired runner to start",
        "raiden runner pair <code> --name <name>, or pass --name",
        3,
      );
    }

    const found = yield* Effect.promise(async () => readSaved(fileOf(chosen)));

    if (found.kind !== "saved") {
      return yield* failure(
        "setup",
        found.kind === "open"
          ? `${fileOf(chosen)} can be read by others (mode ${found.mode.toString(8)})`
          : `No valid runner token at ${fileOf(chosen)}`,
        found.kind === "open"
          ? `chmod 600 ${fileOf(chosen)}`
          : `raiden runner pair <code> --name ${chosen}`,
        3,
      );
    }

    const make = yield* Socket.WebSocketConstructor;

    yield* say(dim(`  sessions run in ${stateDir()}/sessions`));

    const ended = yield* Effect.promise(async () =>
      serve(found.saved, make, (line) => process.stderr.write(`${line}\n`)),
    );

    const why = {
      revoked: [
        `${chosen} was revoked or is not paired`,
        `raiden runner pair <code> --name ${chosen}`,
      ],
      replaced: [
        `Another ${chosen} connected and replaced this one`,
        `raiden runner pair <code> --name ${chosen}`,
      ],
      outdated: ["raiden speaks a newer runner protocol", "Update raiden on this machine"],
    } as const;

    const [message, hint] = why[ended];

    return yield* failure(ended, message, hint, 3);
  }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor)),
);

export const runner = Command.make("runner").pipe(Command.withSubcommands([pair, start]));
